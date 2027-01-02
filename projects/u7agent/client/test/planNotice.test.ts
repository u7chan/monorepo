// 計画の表示: 1 行の要約・時刻・項目の時間と、イベントごとの状態の置き換え。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { PlanNotice } from "../src/components/PlanNotice";
import { chatReducer } from "../src/hooks/chatReducer";
import { initialChatState } from "../src/lib/chatState";
import { planEnding, planItemTime, planSummary, planUpdatedLabel } from "../src/lib/planView";
import type { Plan, SessionPayload } from "../src/types";

const T0 = Date.UTC(2026, 11, 1, 5, 20);
const options = { timeZone: "Asia/Tokyo" };

function planFor(runId = "run-1", statuses: Plan["items"][number]["status"][] = ["completed", "in_progress"]): Plan {
  return { runId, updatedAt: T0, items: statuses.map((status, index) => ({ text: `手順${index + 1}`, status })) };
}

const toolEnd = (plan?: Plan, isError = false) =>
  ({ type: "toolEnd", id: "call-1", isError, output: "", ...(plan ? { plan } : {}) }) as const;
const runStart = (runId: string) => ({ type: "runStart", runId, prompt: "依頼", startedAt: T0, at: T0 }) as const;

test("1 行の要約は進行中、無ければ最初の未着手、全件完了なら完了を示す", () => {
  assert.deepEqual(planSummary(planFor()), { done: 1, total: 2, current: "手順2" });
  assert.equal(planSummary(planFor("run-1", ["completed", "pending", "pending"])).current, "手順2");
  assert.equal(planSummary(planFor("run-1", ["completed"])).current, "すべての項目が完了");
});

test("更新時刻は実行中は経過、終わった後は時刻で出す", () => {
  const plan = planFor();
  assert.equal(planUpdatedLabel(plan, T0 - 5_000, true, options), "たった今", "時計のずれで負にしない");
  assert.equal(planUpdatedLabel(plan, T0 + 12 * 60_000, true, options), "12分前に更新");
  assert.equal(planUpdatedLabel(plan, T0 + 125 * 60_000, true, options), "2時間前に更新");
  assert.equal(planUpdatedLabel(plan, T0 + 60_000, false, options), "14:20 更新");
});

test("項目の時間は測れたものだけを出す", () => {
  const item = { text: "手順", startedAt: T0 };
  assert.equal(planItemTime({ ...item, status: "completed", completedAt: T0 + 380_000 }, T0, options), "6m 20s");
  assert.equal(planItemTime({ ...item, status: "in_progress" }, T0 + 900_000, options), "14:20 開始");
  assert.equal(planItemTime({ text: "手順", status: "completed", completedAt: T0 }, T0, options), undefined);
  assert.equal(planItemTime({ text: "手順", status: "pending" }, T0, options), undefined);
});

test("結末は実行の終わり方で決まり、実行中と再起動の後は出さない", () => {
  assert.equal(planEnding("stopped")?.label, "停止");
  assert.equal(planEnding("error")?.label, "失敗");
  assert.equal(planEnding("running"), undefined);
  assert.equal(planEnding("idle"), undefined);
});

test("計画は成功した更新と payload で置き換わり、別の実行の開始で消える", () => {
  const first = planFor();
  const next = planFor("run-1", ["completed", "completed"]);
  const started = chatReducer(initialChatState, runStart("run-1"));
  const planned = chatReducer(started, toolEnd(first));
  assert.equal(planned.plan, first);
  assert.equal(chatReducer(planned, toolEnd(undefined, true)).plan, first, "失敗した更新では消えない");
  assert.equal(chatReducer(planned, toolEnd(next)).plan, next);
  assert.equal(chatReducer(planned, runStart("run-1")).plan, first, "同じ実行の再送では消えない");
  assert.equal(chatReducer(planned, runStart("run-2")).plan, undefined);
  assert.equal(chatReducer(planned, { type: "newChat" }).plan, undefined);

  const payload = { sessionId: "s", status: "running", messages: [], run: null, pendingSends: [] };
  const resync = (plan?: Plan) =>
    chatReducer(planned, { type: "resync", payload: { ...payload, plan } as unknown as SessionPayload });
  assert.equal(resync(next).plan, next);
  assert.equal(resync().plan, undefined, "計画の無い payload は前の計画を残さない");
});

test("開閉のボタンは閉じた状態から始まり、完了数と現在の項目を名前に含む", () => {
  const html = renderToStaticMarkup(createElement(PlanNotice, { plan: planFor(), status: "stopped" }));
  assert.match(html, /<button[^>]*aria-expanded="false"/);
  assert.match(html, /1\/2/);
  assert.match(html, /手順2/);
  assert.match(html, /停止/);
  assert.doesNotMatch(html, /自己申告/, "閉じている間は中身を出さない");
});

test("実行の結末はライブの終了と再読み込みで同じになり、終わった後の圧縮でも残る", () => {
  const planned = chatReducer(chatReducer(initialChatState, runStart("run-1")), toolEnd(planFor()));
  assert.equal(planned.planRunStatus, "running");
  const payload = (status: string, runStatus: string) =>
    ({
      type: "resync",
      payload: {
        sessionId: "s",
        status,
        messages: [],
        pendingSends: [],
        plan: planFor(),
        run: { id: "run-1", status: runStatus, startedAt: T0, tools: [] },
      } as unknown as SessionPayload,
    }) as const;
  for (const status of ["completed", "stopped", "error"] as const) {
    const ended = chatReducer(planned, { type: "runEnd", runId: "run-1", status, queueDepth: 0, durationMs: 1 });
    assert.equal(ended.planRunStatus, status);
    assert.equal(chatReducer(ended, payload(status, status)).planRunStatus, status);
    assert.equal(chatReducer(ended, payload("compacting", status)).planRunStatus, status);
    assert.equal(chatReducer(ended, runStart("run-2")).planRunStatus, "running");
  }
  assert.equal(chatReducer(planned, payload("compacting", "running")).planRunStatus, "running");
});
