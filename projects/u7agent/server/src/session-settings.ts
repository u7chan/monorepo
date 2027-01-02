/**
 * pi SDK へ渡すセッション 1 件分の設定。compaction・steering・retry の値と、resource loader の組み立てを持つ。
 */
import {
  DefaultResourceLoader,
  SettingsManager,
  type ResourceDiagnostic,
  type Skill,
} from "@earendil-works/pi-coding-agent";
import { createPlanContextExtension } from "./plan-tool";
import type { SecretMasker } from "./redact";
import { createSecretRedactionExtension } from "./secret-guard";

/**
 * SDK 1.4.0 以降は自動圧縮の閾値のみを決める (65,536 は出力枠確保時の名残)。
 * 圧縮を遅らせる引き下げは発火条件の再検証が要るため、SDK 更新とは分ける。
 */
const DEFAULT_COMPACTION_RESERVE_TOKENS = 65_536;
/** SDK の compaction の既定値 (SettingsManager と同じ) */
const DEFAULT_COMPACTION_KEEP_RECENT_TOKENS = 20_000;

/**
 * compaction の閾値を下げて発火させやすくする検証用の環境変数を読む。
 * 未設定・不正値 (0 以下・非整数・非数値) は undefined を返し、u7agent の既定を使う (デプロイ影響なし)。
 */
export function parseCompactionTokenKnob(raw: string | undefined): number | undefined {
  const value = Number(raw?.trim());
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function compactionSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): {
  enabled: true;
  reserveTokens: number;
  keepRecentTokens: number;
} {
  return {
    enabled: true,
    reserveTokens: parseCompactionTokenKnob(env.PI_COMPACTION_RESERVE_TOKENS) ?? DEFAULT_COMPACTION_RESERVE_TOKENS,
    keepRecentTokens:
      parseCompactionTokenKnob(env.PI_COMPACTION_KEEP_RECENT_TOKENS) ?? DEFAULT_COMPACTION_KEEP_RECENT_TOKENS,
  };
}

/**
 * 受付済み steering を次モデル判断前にまとめて注入するモード (1 件ずつだと都度判断が走る)。
 * in-memory 設定のみで指定し、ユーザーの pi 設定ファイルや UI には出さない。
 */
export const SESSION_STEERING_MODE = "all" as const;

/** セッション設定へ渡す compaction の値 (SDK の Settings の一部) */
type SessionCompactionSettings = NonNullable<Parameters<typeof SettingsManager.inMemory>[0]>["compaction"];

/**
 * セッション 1 件分の in-memory 設定 (SDK 設定ファイルは読ませない)。
 * `cacheWarming: "off"` を明示しないと SDK 1.5.1 既定 `"idle"` が待機中に課金通信を送る。
 */
export function createSessionSettings(
  compaction: SessionCompactionSettings,
): Parameters<typeof SettingsManager.inMemory>[0] {
  return {
    compaction,
    retry: { enabled: true, maxRetries: 2 },
    steeringMode: SESSION_STEERING_MODE,
    cacheWarming: "off",
  };
}

export interface SessionResourceLoaderInput {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  secretMasker: SecretMasker;
  appendSystemPrompt: string[];
  /** サンドボックスで発見済みのファイルスキル。skillsOverride で SDK の一覧へ足す */
  fileSkills?: Skill[];
  /** 子セッションは索引を渡さない (発見もしない)。既定 true */
  injectSkills?: boolean;
  /** 計画ツールを公開したセッションだけが渡す。圧縮で落ちた計画を補う対象の run を引く */
  activePlanRunId?: () => string | undefined;
}

/**
 * セッションの resource loader。`.pi` / `~/.pi/agent` を読ませないため noSkills は維持したまま、
 * 発見済みのファイルスキルを skillsOverride で注入する (ネイティブ発見・祖先さかのぼりは使わない)。
 */
export function createSessionResourceLoader(input: SessionResourceLoaderInput): DefaultResourceLoader {
  return new DefaultResourceLoader({
    cwd: input.cwd,
    agentDir: input.agentDir,
    settingsManager: input.settingsManager,
    // Web には拡張ダイアログに答える TUI が無いため決定論を優先し、noExtensions でも
    // 読み込まれる extensionFactories だけをインターフェイスにする。
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      createSecretRedactionExtension(input.secretMasker),
      ...(input.activePlanRunId ? [createPlanContextExtension(input.activePlanRunId)] : []),
    ],
    appendSystemPrompt: input.appendSystemPrompt,
    ...(input.injectSkills === false
      ? {}
      : {
          skillsOverride: (base: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => ({
            skills: [...base.skills, ...(input.fileSkills ?? [])],
            diagnostics: base.diagnostics,
          }),
        }),
  });
}
