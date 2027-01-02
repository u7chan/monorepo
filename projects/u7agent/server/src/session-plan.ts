/**
 * 会話 1 件の計画を履歴から導出する (`docs/plan.md`)。`SessionMeta` へ重ねて保存すると、
 * 送り直しで破棄した枝の計画が残る。
 */
import { branchEntriesOf } from "./pi-runtime";
import { UPDATE_PLAN_TOOL_NAME, latestPlanEntry, planOf } from "./plan-tool";
import type { SecretMasker } from "./redact";
import type { Plan } from "./schema";
import type { SessionRecord } from "./session-record";

/** 現行ブランチの最新の計画。結果が履歴へ入る前の短い間は、実行中の `tools` で補う */
export function latestPlanOf(record: SessionRecord): Plan | undefined {
  const stored = latestPlanEntry(branchEntriesOf(record.session))?.plan;
  if (record.run?.status !== "running") return stored;
  const live = [...record.tools.values()].filter((tool) => tool.plan !== undefined).at(-1)?.plan;
  return live && (!stored || stored.runId !== live.runId || live.updatedAt >= stored.updatedAt) ? live : stored;
}

/** 直近の run の id。再起動・分岐の直後は run を持たないため、最後の送信の記録から引く */
function latestRunIdOf(record: SessionRecord): string | undefined {
  if (record.run) return record.run.id;
  const user = branchEntriesOf(record.session)
    .filter((entry) => (entry.message as { role?: unknown } | undefined)?.role === "user")
    .at(-1);
  if (!user) return undefined;
  return (record.userMessageSends.get(user.message as object) ?? record.entrySends.get(String(user.id)))?.runId;
}

/** 画面へ出す計画。計画を出した run が直近でなければ出さない */
export function sessionPlanOf(record: SessionRecord, masker: SecretMasker): Plan | undefined {
  const { toolNames } = record.agent;
  if (toolNames !== undefined && !toolNames.includes(UPDATE_PLAN_TOOL_NAME)) return undefined;
  const plan = latestPlanOf(record);
  if (!plan || plan.runId !== latestRunIdOf(record)) return undefined;
  // 更新の後に登録された秘密値も隠す
  return planOf(UPDATE_PLAN_TOOL_NAME, { plan }, masker);
}
