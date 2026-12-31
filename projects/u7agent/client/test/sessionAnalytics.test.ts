import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { SessionAnalyticsView } from "../src/components/SessionAnalyticsDialog";
import {
  analyticsTotals,
  contextPointXs,
  durationTickLabel,
  durationTicks,
  markX,
  tokenTicks,
  visibleLimit,
  type AnalyticsTurn,
  contextRows,
} from "../src/lib/sessionAnalytics";
import type { SessionAnalytics } from "../src/types";

function turn(overrides: Partial<AnalyticsTurn> & { entryId: string }): AnalyticsTurn {
  return {
    label: overrides.entryId,
    state: "completed",
    responses: 1,
    tokens: { input: 100, output: 10, cacheRead: 1_000, cacheWrite: 50 },
    costUsd: 0.5,
    models: [],
    timing: { durationMs: 60_000, waitMs: 5_000, queueMs: 0 },
    ...overrides,
  };
}

function render(data: Partial<SessionAnalytics>): string {
  return renderToStaticMarkup(
    createElement(SessionAnalyticsView, {
      data: { sessionId: "s", turns: [], context: [], marks: [], omittedRuns: 0, ...data },
      onJump: () => {},
    }),
  );
}

test("時間の合計は計測できたターンだけ、トークンと費用は全ターンを足す", () => {
  const totals = analyticsTotals([
    turn({ entryId: "a" }),
    turn({ entryId: "b", state: "unrecorded", timing: undefined }),
  ]);
  assert.equal(totals.durationMs, 60_000);
  assert.equal(totals.waitMs, 5_000);
  assert.equal(totals.timedTurns, 1);
  assert.equal(totals.tokens, 2_320);
  assert.equal(totals.costUsd, 1);
});

test("目盛りは 0 から最大値を覆い、4 本以内の切りのよい値になる", () => {
  for (const max of [0, 1, 900, 61_000, 187_000, 3_700_000, 200_000_000, 900_000_000]) {
    for (const ticks of [durationTicks(max), tokenTicks(max)]) {
      assert.equal(ticks[0], 0);
      assert.ok((ticks.at(-1) ?? 0) >= max, `${max} を覆う`);
      assert.ok(ticks.length >= 2 && ticks.length <= 4, `${max}: ${ticks.length} 本`);
    }
  }
  assert.deepEqual(durationTicks(187_000).map(durationTickLabel), ["0", "2m", "4m"]);
  assert.deepEqual(tokenTicks(45_000), [0, 20_000, 40_000, 60_000]);
});

test("上限の線は、使用量が近づいたときだけ重ねる", () => {
  assert.equal(visibleLimit(20_000, 1_000_000), undefined);
  assert.equal(visibleLimit(90_000, 200_000), 200_000);
  assert.equal(visibleLimit(90_000, undefined), undefined);
});

test("応答の点は属するターンの帯に収まり、圧縮の線は前後の点の間に入る", () => {
  const xs = contextPointXs(
    [
      { turn: 0, tokens: 1 },
      { turn: 0, tokens: 1 },
      { turn: 2, tokens: 1 },
    ],
    30,
  );
  assert.deepEqual(xs, [10, 20, 75]);
  assert.equal(markX(1, xs, 90), 15);
  assert.ok(markX(0, xs, 90) < xs[0]);
  assert.ok(markX(3, xs, 90) > xs[2]);
});

test("計測できないターンがあれば、合計の範囲と含めない実行を文字で示す", () => {
  const html = render({
    turns: [turn({ entryId: "a" }), turn({ entryId: "b", state: "interrupted", timing: undefined })],
    omittedRuns: 2,
  });
  assert.match(html, /2 ターン中 1 ターンを計測/);
  assert.match(html, /中断/);
  assert.match(html, /実行 2 回は含みません/);
});

test("ターンが無い会話では、空の合計ではなく案内を出す", () => {
  assert.match(render({}), /まだターンがありません/);
});

test("応答ごとの文脈の値と圧縮・リセットの位置を、ターンごとに時系列で読める", () => {
  const context = [
    { turn: 0, tokens: 100 },
    { turn: 0, tokens: 200 },
    { turn: 2, tokens: 50 },
  ];
  const marks = [
    { kind: "compaction" as const, beforePoint: 1 },
    { kind: "reset" as const, beforePoint: 2 },
    { kind: "compaction" as const, beforePoint: 3 },
  ];
  assert.deepEqual(contextRows({ context, marks }), [
    {
      turn: 0,
      steps: [{ kind: "response", tokens: 100 }, "compaction", { kind: "response", tokens: 200 }],
    },
    { turn: 2, steps: ["reset", { kind: "response", tokens: 50 }, "compaction"] },
  ]);
  assert.deepEqual(contextRows({ context: [], marks: [{ kind: "reset", beforePoint: 0 }] }), [
    { turn: undefined, steps: ["reset"] },
  ]);
});
