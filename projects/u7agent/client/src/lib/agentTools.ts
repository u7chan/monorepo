/** 会話 (または新しい会話) で使えるツールの見せ方。会話は作成時の許可リストで動き、今の定義とは別に扱う。 */
import type { ToolCatalogEntry } from "../types";
import { isNameAllowed, missingNames } from "./agentAllowlist";
import { unavailableToolReason } from "./tools";
import { GITHUB_PULL_REQUEST_TOOL_NAME } from "server/wait-total";

export type AgentToolRow = { name: string; description: string; usable: boolean; allowed: boolean; notes: string[] };

export type AgentToolsView = {
  usable: AgentToolRow[];
  unusable: AgentToolRow[];
  /** 保存した名前のうち、今の一覧に無いもの */
  missing: string[];
  /** エージェントの許可の範囲。絞っていない / すべてオフ / 一部だけを区別する */
  allowance: string;
  /** 会話を始めた後の定義の変化。無ければ undefined */
  notice?: string;
};

export type AgentToolsInput = {
  tools: ToolCatalogEntry[];
  toolNames: string[] | undefined;
  /** 会話のときだけ渡す、今のエージェント定義。null は定義が一覧に無いこと (削除など) */
  current?: { toolNames?: string[] | undefined } | null;
  /** 「GitHub への PR 作成」の状態。undefined はアプリの設定で使えないこと */
  githubPublish: boolean | undefined;
};

const NOW_ON = "今のエージェント設定ではオンです。新しい会話から使えます";
const NOW_OFF = "今のエージェント設定ではオフですが、この会話では使えます";
const NOW_OFF_UNUSABLE = "今のエージェント設定ではオフです";
const changedNotice = (names: string[]) =>
  `会話を始めた後に、エージェントのツールが変わっています（${names.join("、")}）。この会話は、始めた時点の設定で動きます。`;
const DELETED = "このエージェントは今の一覧にありません。この会話は、始めた時点の設定で動きます。";
const GITHUB_DISABLED = "設定 → GitHub（/settings/github）で、会話からの PR 作成を有効にすると使えます";
const GITHUB_OFF = "この会話ではオフです。入力欄の上の GitHub アイコンからオンにできます";

function allowanceOf(toolNames: string[] | undefined): string {
  if (toolNames === undefined) return "エージェントはツールを絞っていません";
  return toolNames.length === 0
    ? "エージェントはすべてのツールをオフにしています"
    : "エージェントが選んだツールだけです";
}

export function agentToolsView({ tools, toolNames, current, githubPublish }: AgentToolsInput): AgentToolsView {
  const names = tools.map((tool) => tool.name);
  const changed: string[] = [];
  const rows = tools.map((tool): AgentToolRow => {
    const allowed = isNameAllowed(toolNames, names, tool.name);
    const isGithub = tool.name === GITHUB_PULL_REQUEST_TOOL_NAME;
    const blocked = !tool.available
      ? (unavailableToolReason(tool.reason) ?? unavailableToolReason("unknown"))
      : isGithub && allowed && githubPublish === undefined
        ? GITHUB_DISABLED
        : undefined;
    const usable = allowed && blocked === undefined;
    const notes: string[] = [];
    if (allowed && blocked) notes.push(blocked);
    if (usable && isGithub && githubPublish === false) notes.push(GITHUB_OFF);
    if (current && isNameAllowed(current.toolNames, names, tool.name) !== allowed) {
      changed.push(tool.name);
      if (!allowed) notes.push(blocked ? `今のエージェント設定ではオンですが、${blocked}` : NOW_ON);
      else notes.push(usable ? NOW_OFF : NOW_OFF_UNUSABLE);
    }
    return { name: tool.name, description: tool.description, usable, allowed, notes };
  });
  const notice = current === null ? DELETED : changed.length > 0 ? changedNotice(changed) : undefined;
  return {
    usable: rows.filter((row) => row.usable),
    unusable: rows.filter((row) => !row.usable),
    missing: missingNames(toolNames, names),
    allowance: allowanceOf(toolNames),
    ...(notice === undefined ? {} : { notice }),
  };
}
