/**
 * BFF 側で pi SDK に登録する「リモート実行ツール」定義。メタデータだけ SDK の組込み定義から借り、
 * execute() はサンドボックス API へのプロキシに差し替える (grep / find も含め、ローカル実行へのフォールバックは無い)。
 */
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { looksBlockedByPolicy } from "../network-access";
import type { SandboxToolClient } from "./client";
import { builtinSkillEnabled, builtinSkillForRequestedPath, formatBuiltinSkillBody } from "../builtin-skills";
import { wrapToolDefinitionWithSecretMasker } from "../secret-guard";
import type { SecretMasker } from "../redact";

/** サンドボックスで実行可能なツール名 (service.ts の提供リストと一致させる) */
export const REMOTE_TOOL_NAMES = ["bash", "read", "edit", "write", "grep", "find", "ls"] as const;

export type RemoteToolName = (typeof REMOTE_TOOL_NAMES)[number];

/** SDK の bash 指針は exposeSessionEnvironment=false で落ちるため、まとめて実行する作法はここで持つ */
export const BASH_PROMPT_GUIDELINES = [
  "Combine independent read-only checks (rg, fd, git log, ...) into one bash call with clear section labels; split into another call only when you must see a result before deciding the next command.",
  "Keep each command's output narrow (paths, counts, matching lines) so a combined call does not get truncated.",
] as const;

type AnyToolDefinition = ToolDefinition<any, any, any>;
type RemoteToolFactory = (cwd: string) => AnyToolDefinition;

/** サンドボックスに無いツール名 (BFF のプラットフォーム判定由来の powershell など) */
export class UnknownRemoteToolError extends Error {
  constructor(name: string) {
    super(`サンドボックスでは実行できないツールが指定されています: ${name}`);
    this.name = "UnknownRemoteToolError";
  }
}

const TOOL_FACTORIES: Record<RemoteToolName, RemoteToolFactory> = {
  bash: (cwd) => createBashToolDefinition(cwd, { exposeSessionEnvironment: false }),
  read: (cwd) => createReadToolDefinition(cwd),
  edit: (cwd) => createEditToolDefinition(cwd),
  write: (cwd) => createWriteToolDefinition(cwd),
  grep: (cwd) => createGrepToolDefinition(cwd),
  find: (cwd) => createFindToolDefinition(cwd),
  ls: (cwd) => createLsToolDefinition(cwd),
};

export interface RemoteToolDefinitionOptions {
  /** セッションの作業ディレクトリ (絶対パス)。組込み定義のメタデータと組み込みスキルの相対パス解決に使う */
  cwd: string;
  /** ワークスペース root (絶対パス)。組み込みスキルの仮想パス (`<root>/.u7agent/builtin-skills/...`) の基準 */
  rootCwd: string;
  /** サンドボックスへ要求する作業ディレクトリ (rootCwd 相対。"" は root) */
  sandboxCwd: string;
  client: SandboxToolClient;
  masker: SecretMasker;
  /** PI_AGENT_TOOLS 由来の登録ツール名 */
  tools: readonly string[];
  /**
   * 組み込みスキルの許可リスト (エージェント定義の `builtinSkillNames`)。undefined = 全部 ON、`[]` = すべて OFF。
   * 外した組み込みの仮想パスは横取りせずサンドボックスへ委譲し、実体の無い普通のパスとして 404 になる。
   */
  builtinSkillNames?: readonly string[] | undefined;
  /**
   * この実行の子プロセスへ足す環境変数 (作業フォルダの「変数」)。exec のたびに解決し、
   * bash のときだけサンドボックスへ渡す。未指定なら注入なし
   */
  envForCwd?: (sandboxCwd: string) => Record<string, string>;
  /**
   * この実行の Git identity。exec のたびに解決し、bash のときだけ送る。`null` は「未設定」で、
   * サンドボックスは `useConfigOnly` だけの config を使う。未指定 (旧 sandbox 構成) なら送らない。
   */
  gitConfigForExec?: () => { userName: string; userEmail: string } | null;
  /**
   * この実行で 443 を開いてよいか。exec のたびに解決し、bash のときだけ送る。未指定なら送らない
   * (旧 BFF と同じく従来の許可ポート)。
   */
  networkAccessForExec?: () => boolean;
  /** 443 を閉じて実行した bash が接続に失敗したとき、結果の末尾へ足す案内 */
  networkBlockedHint?: () => string;
}

/** 戻り値は customTools として SDK へ渡す。すべて秘密マスクで包む。 */
export function createRemoteToolDefinitions(options: RemoteToolDefinitionOptions): ToolDefinition[] {
  const { cwd, rootCwd, sandboxCwd, client, masker, tools, builtinSkillNames, envForCwd, gitConfigForExec } = options;
  const definitions: ToolDefinition[] = [];
  for (const name of tools) {
    if (!(REMOTE_TOOL_NAMES as readonly string[]).includes(name)) {
      throw new UnknownRemoteToolError(name);
    }
    const factory = TOOL_FACTORIES[name as RemoteToolName];
    const local = factory(cwd);
    definitions.push(
      wrapToolDefinitionWithSecretMasker(
        {
          name: local.name,
          label: local.label,
          description: local.description,
          promptSnippet: local.promptSnippet,
          promptGuidelines: name === "bash" ? [...BASH_PROMPT_GUIDELINES] : local.promptGuidelines,
          parameters: local.parameters,
          constrainedSampling: local.constrainedSampling,
          executionMode: local.executionMode,
          prepareArguments: local.prepareArguments,
          execute: async (toolCallId, params, signal, onUpdate, _ctx) => {
            // 組み込みスキルはワークスペースに実体が無い仮想パスなので、read だけは BFF が本文を返す。
            // サンドボックスへ送らない (ls / grep / find / bash からは見えない)。共通スキルは
            // 実ファイルなので、ここでは横取りせず通常の read としてサンドボックスへ委ねる
            if (name === "read") {
              const requested = (params as { path?: unknown } | undefined)?.path;
              const page = params as { offset?: number; limit?: number };
              const builtin = builtinSkillForRequestedPath(requested, { cwd, rootCwd });
              if (builtin && builtinSkillEnabled(builtin.name, builtinSkillNames)) {
                const text = formatBuiltinSkillBody(builtin, { offset: page.offset, limit: page.limit });
                return { content: [{ type: "text", text }] } as Awaited<ReturnType<AnyToolDefinition["execute"]>>;
              }
            }
            // BFF 側の実ファイルシステム (ctx の cwd) は渡さず、サンドボックス側だけをパス解決の源にする。
            // セッションの cwd は rootCwd 相対で渡し、サンドボックス側で root 配下の実パスへ解決させる。
            // 環境変数 (作業フォルダの「変数」) は子プロセスを起こす bash にだけ足す。
            const env = name === "bash" ? envForCwd?.(sandboxCwd) : undefined;
            // gitConfig は常に付ける (未設定も null で伝え、useConfigOnly を効かせる)。
            // 付けないと旧 BFF と同じ「何もしない」になり、未設定の端末で仮 identity が復活する
            const gitConfig = name === "bash" && gitConfigForExec ? gitConfigForExec() : undefined;
            // egress ポリシーも exec のたびに解決する (承認は同じ会話の途中で変わる)
            const networkAccess = name === "bash" ? options.networkAccessForExec?.() : undefined;
            const hintFor = (output: string): string | undefined =>
              networkAccess === false && looksBlockedByPolicy(output) ? options.networkBlockedHint?.() : undefined;
            const execution = client.execute(name, {
              toolCallId,
              params,
              cwd: sandboxCwd || undefined,
              ...(env && Object.keys(env).length > 0 ? { env } : {}),
              ...(gitConfig !== undefined ? { gitConfig } : {}),
              ...(networkAccess !== undefined ? { networkAccess } : {}),
              signal,
              onUpdate: onUpdate as ((partial: { content: unknown; details?: unknown }) => void) | undefined,
            });
            const result = await execution.catch((error: unknown) => {
              // 非 0 終了の bash は出力を message に載せて throw する
              const hint = error instanceof Error ? hintFor(error.message) : undefined;
              if (hint === undefined) throw error;
              throw new Error(`${(error as Error).message}\n\n${hint}`, { cause: error });
            });
            const hint = hintFor(JSON.stringify(result.content));
            const content =
              hint !== undefined && Array.isArray(result.content)
                ? [...result.content, { type: "text", text: hint }]
                : result.content;
            return { content, details: result.details } as Awaited<ReturnType<AnyToolDefinition["execute"]>>;
          },
        } satisfies AnyToolDefinition,
        masker,
      ),
    );
  }
  return definitions;
}
