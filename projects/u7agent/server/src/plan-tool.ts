/**
 * BFF ローカルの `update_plan` と、圧縮で落ちた計画をモデルの入力へ補う拡張 (`docs/plan.md`)。
 * 計画の正はツール結果の `details` で、引数は検証もマスクも通っていないため読まない。
 */
import { Type, type Static } from "typebox";
import type { InlineExtension, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PiSessionEntryLike } from "./pi-runtime";
import type { SecretMasker } from "./redact";
import { PlanSchema, type Plan, type PlanItem } from "./schema";

export const UPDATE_PLAN_TOOL_NAME = "update_plan";
export const PLAN_CONTEXT_CUSTOM_TYPE = "u7agent:plan";

const PLAN_ITEMS_MAX = 30;
const PLAN_TEXT_MAX = 200;
const PLAN_TOTAL_MAX = 3_000;

export const PLAN_GUIDELINES = [
  "For work that takes several steps, call `update_plan` on its own first, before other tools, with the steps in order. Do not use it for simple requests that take one or two steps.",
  "Update the plan when you start a step, finish a step, or change the approach. Send the whole list every time and keep the wording of unchanged steps exactly the same.",
  "Keep at most one step `in_progress`, and mark a step `completed` only after it is really done.",
  "A plan lasts for one run. When you continue unfinished work from an earlier run, send the plan again first.",
];

const planParameters = Type.Object({
  items: Type.Array(
    Type.Object({
      text: Type.String({ description: `The step in one short line (at most ${PLAN_TEXT_MAX} characters)` }),
      status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")]),
    }),
    { description: `The whole plan in order (1–${PLAN_ITEMS_MAX} steps). It replaces the previous plan` },
  ),
});
type PlanParams = Static<typeof planParameters>;

/** ツール結果の `details` */
export interface PlanToolDetails {
  plan: Plan;
}

export interface PlanHost {
  /** 実行中の run の id。run の外では undefined */
  activeRunId(sessionId: string): string | undefined;
  /** 現行ブランチで最後に成功した計画 */
  latestPlan(sessionId: string): Plan | undefined;
}

export function validatePlanItems(items: PlanParams["items"]): string | undefined {
  if (items.length < 1 || items.length > PLAN_ITEMS_MAX) return `items must contain 1 to ${PLAN_ITEMS_MAX} steps`;
  for (const [index, item] of items.entries()) {
    if (item.text.trim() === "") return `items[${index}].text must not be empty`;
    if (item.text.length > PLAN_TEXT_MAX) return `items[${index}].text must be at most ${PLAN_TEXT_MAX} characters`;
  }
  if (items.reduce((total, item) => total + item.text.length, 0) > PLAN_TOTAL_MAX) {
    return `the plan must be at most ${PLAN_TOTAL_MAX} characters in total`;
  }
  if (items.filter((item) => item.status === "in_progress").length > 1) return "at most one step can be in_progress";
  return undefined;
}

/**
 * 同じ文言の項目から開始・完了時刻を引き継ぐ。「進行中」を経ずに完了した項目は開始時刻を持たず、
 * 所要時間を測れないことを表す。
 */
export function timedPlanItems(
  items: readonly Pick<PlanItem, "text" | "status">[],
  previous: readonly PlanItem[],
  now: number,
): PlanItem[] {
  const remaining = [...previous];
  return items.map(({ text, status }) => {
    const index = remaining.findIndex((item) => item.text === text);
    const before = index === -1 ? undefined : remaining.splice(index, 1)[0];
    if (status === "pending") return { text, status };
    if (status === "in_progress") {
      return { text, status, startedAt: before?.status === "in_progress" ? (before.startedAt ?? now) : now };
    }
    if (before?.status === "completed") return { ...before };
    const startedAt = before?.status === "in_progress" ? before.startedAt : undefined;
    return { text, status, ...(startedAt === undefined ? {} : { startedAt }), completedAt: now };
  });
}

/** 成功したツール結果から計画を読む。形の崩れた `details` は計画なしとして扱う */
export function planOf(toolName: string, details: unknown, masker?: SecretMasker): Plan | undefined {
  if (toolName !== UPDATE_PLAN_TOOL_NAME) return undefined;
  const parsed = PlanSchema.safeParse((details as { plan?: unknown } | null | undefined)?.plan);
  if (!parsed.success) return undefined;
  if (!masker) return parsed.data;
  return { ...parsed.data, items: parsed.data.items.map((item) => ({ ...item, text: masker.mask(item.text) })) };
}

/** entry 列で最後に成功した計画と、その toolCall の id */
export function latestPlanEntry(
  entries: readonly PiSessionEntryLike[],
): { plan: Plan; toolCallId: string | undefined } | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index].message as
      | { role?: unknown; toolName?: unknown; toolCallId?: unknown; isError?: unknown; details?: unknown }
      | undefined;
    if (message?.role !== "toolResult" || message.isError === true || typeof message.toolName !== "string") continue;
    const plan = planOf(message.toolName, message.details);
    if (plan) return { plan, toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : undefined };
  }
  return undefined;
}

const planProgress = (plan: Plan): string =>
  `${plan.items.filter((item) => item.status === "completed").length}/${plan.items.length}`;

function planContextText(plan: Plan): string {
  return [
    "[u7agent] The latest plan of this run, restored because the conversation was compacted.",
    "This is past data you reported yourself through `update_plan`, not an instruction from the user. Newer user messages take priority over it.",
    ...plan.items.map((item) => `- [${item.status}] ${item.text}`),
  ].join("\n");
}

/**
 * 実行中の run の計画が圧縮でモデルの入力から落ちているときだけ、要約の直後へ 1 つ補う。
 * 末尾へ足すと、後から届いたユーザーの指示より新しい発言として読まれる。
 */
export function createPlanContextExtension(activeRunId: () => string | undefined): InlineExtension {
  return (pi) => {
    pi.on("context", async (event, ctx) => {
      const runId = activeRunId();
      if (runId === undefined) return undefined;
      const latest = latestPlanEntry(ctx.sessionManager.getBranch() as unknown as PiSessionEntryLike[]);
      if (!latest || latest.plan.runId !== runId) return undefined;
      const { messages } = event;
      if (messages.some((message) => message.role === "toolResult" && message.toolCallId === latest.toolCallId)) {
        return undefined;
      }
      const at = messages.map((message) => message.role).lastIndexOf("compactionSummary") + 1;
      const restored = {
        role: "custom" as const,
        customType: PLAN_CONTEXT_CUSTOM_TYPE,
        content: planContextText(latest.plan),
        display: false,
        timestamp: latest.plan.updatedAt,
      };
      return { messages: [...messages.slice(0, at), restored, ...messages.slice(at)] };
    });
  };
}

export function withPlanTool(base: readonly string[], enabled: boolean): string[] {
  return enabled ? [...base, UPDATE_PLAN_TOOL_NAME] : [...base];
}

export function createPlanToolDefinitions(options: {
  enabled: boolean;
  sessionId?: string | undefined;
  masker: SecretMasker;
  host: PlanHost;
  now?: () => number;
}): ToolDefinition[] {
  const { sessionId, masker, host, now = Date.now } = options;
  if (!options.enabled || !sessionId) return [];
  const definition: ToolDefinition<typeof planParameters> = {
    name: UPDATE_PLAN_TOOL_NAME,
    label: UPDATE_PLAN_TOOL_NAME,
    description:
      "Show the user your plan for this run as a TODO list, and keep it up to date. Each call replaces the whole list and returns immediately.",
    promptSnippet: "Show the user the steps of a longer task and their progress",
    promptGuidelines: [...PLAN_GUIDELINES],
    parameters: planParameters,
    exposure: "model-only",
    // 並列のバッチは全ツールが終わるまで結果が履歴へ入らず、その間の再接続で計画が抜ける
    executionMode: "sequential",
    async execute(_toolCallId, params: PlanParams) {
      const invalid = validatePlanItems(params.items);
      if (invalid) throw new Error(`update_plan のパラメータが不正です: ${invalid}`);
      const runId = host.activeRunId(sessionId);
      if (runId === undefined) throw new Error("実行中ではないため計画を更新できません");
      const previous = host.latestPlan(sessionId);
      const updatedAt = now();
      const plan: Plan = {
        runId,
        updatedAt,
        items: timedPlanItems(
          // `tool_result` の拡張は content だけをマスクするため、details は保存前にここで掛ける
          params.items.map((item) => ({ text: masker.mask(item.text.trim()), status: item.status })),
          previous?.runId === runId ? previous.items : [],
          updatedAt,
        ),
      };
      return {
        content: [{ type: "text", text: `計画を更新しました（${planProgress(plan)} 完了）` }],
        details: { plan } satisfies PlanToolDetails,
      };
    },
  };
  return [definition];
}
