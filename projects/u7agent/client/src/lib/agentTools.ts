/** 会話 (または新しい会話) で使えるツールの見せ方。会話は作成時の許可リストで動き、今の定義とは別に扱う。 */
import type { ToolCatalogEntry } from "../types";
import { isNameAllowed, missingNames } from "./agentAllowlist";
import { TOOL_GROUP_LABELS, groupTools, unavailableToolReason } from "./tools";
import { GITHUB_PULL_REQUEST_TOOL_NAME } from "server/wait-total";

export type AgentToolRow = {
  name: string;
  description: string;
  usable: boolean;
  /** 会話を始めた後に、エージェントの設定がどちらへ変わったか */
  change?: "on" | "off";
  note?: string;
};

export type AgentToolGroup = { label: string; usableCount: number; rows: AgentToolRow[] };

export type AgentToolsView = {
  /** 設定のツール欄と同じ区分と並び */
  groups: AgentToolGroup[];
  /** 保存した名前のうち、今の一覧に無いもの */
  missing: string[];
  /** エージェントの許可の範囲。絞っていない / すべてオフ / 一部だけを区別する */
  allowance: string;
  changedCount: number;
  /** 会話のエージェントが、今の一覧に無い (削除など) */
  agentMissing: boolean;
};

export type AgentToolsInput = {
  tools: ToolCatalogEntry[];
  toolNames: string[] | undefined;
  /** 会話のときだけ渡す、今のエージェント定義。null は定義が一覧に無いこと (削除など) */
  current?: { toolNames?: string[] | undefined } | null;
  /** 設定で「会話からの PR 作成」が使えるか。ツール一覧の `available` はこの設定を見ない */
  githubPublishAvailable: boolean;
  /** 会話の「GitHub への PR 作成」。undefined は切替が無いこと */
  githubPublish: boolean | undefined;
};

const GITHUB_DISABLED = "設定 → GitHub（/settings/github）で無効です";
const GITHUB_OFF = "入力欄の上の GitHub アイコンでオンにすると使えます";

function allowanceOf(toolNames: string[] | undefined): string {
  if (toolNames === undefined) return "エージェントの制限なし";
  return toolNames.length === 0 ? "エージェントで全部オフ" : "エージェントで選んだものだけ";
}

/** 変わった行、使える行、使えない行の順。一覧が長く、変わった行が下に埋もれると気づけない */
const rowRank = (row: AgentToolRow) => (row.change !== undefined ? 0 : row.usable ? 1 : 2);

export function agentToolsView(input: AgentToolsInput): AgentToolsView {
  const { tools, toolNames, current, githubPublishAvailable, githubPublish } = input;
  const names = tools.map((tool) => tool.name);
  const rowOf = (tool: ToolCatalogEntry): AgentToolRow => {
    const allowed = isNameAllowed(toolNames, names, tool.name);
    const allowedNow = current ? isNameAllowed(current.toolNames, names, tool.name) : allowed;
    const isGithub = tool.name === GITHUB_PULL_REQUEST_TOOL_NAME;
    const blocked = !tool.available
      ? unavailableToolReason(tool.reason ?? "unknown")
      : isGithub && !githubPublishAvailable
        ? GITHUB_DISABLED
        : undefined;
    const usable = allowed && blocked === undefined;
    // どちらの設定でもオフのツールに、使えない理由を重ねない
    const note =
      allowed || allowedNow
        ? (blocked ?? (usable && isGithub && githubPublish === false ? GITHUB_OFF : undefined))
        : undefined;
    return {
      name: tool.name,
      description: tool.description,
      usable,
      ...(allowed === allowedNow ? {} : { change: allowedNow ? "on" : "off" }),
      ...(note === undefined ? {} : { note }),
    };
  };
  const groups = groupTools(tools).map((entry) => {
    const rows = entry.tools.map(rowOf).sort((a, b) => rowRank(a) - rowRank(b));
    return {
      label: TOOL_GROUP_LABELS[entry.group],
      usableCount: rows.filter((row) => row.usable).length,
      rows,
    };
  });
  return {
    groups,
    missing: missingNames(toolNames, names),
    allowance: allowanceOf(toolNames),
    changedCount: groups.flatMap(({ rows }) => rows).filter((row) => row.change !== undefined).length,
    agentMissing: current === null,
  };
}
