// Context ゲージの内訳の描画と数値の表記。開閉とホバーはブラウザで確認する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContextBreakdownView } from "../src/components/composer/ContextBreakdownView";
import { formatKiloTokens, formatShare } from "../src/lib/usageFormat";
import type { ContextBreakdown } from "../src/types";

const breakdown = (tokens: number | null): ContextBreakdown => ({
  context: { tokens, contextWindow: 200_000, percent: tokens === null ? null : 2 },
  groups: [
    { id: "system", tokens: 3000, items: [{ label: "ルール", tokens: 3000, text: "文面" }] },
    { id: "tools", tokens: 1000, count: 1, items: [{ label: "read", tokens: 1000, text: "Read" }] },
    { id: "skills", tokens: 0, count: 0, items: [] },
    { id: "conversation", tokens: 20, items: [{ label: "あなたの発言", tokens: 20 }] },
    { id: "toolResults", tokens: 0, items: [] },
  ],
});
const render = (value: ContextBreakdown): string =>
  renderToStaticMarkup(createElement(ContextBreakdownView, { breakdown: value, open: true }));

test("トークン数は桁をそろえた k で表し、0 と極小値を区別する", () => {
  assert.deepEqual([0, 20, 290, 1260, 255_500].map(formatKiloTokens), ["0.0k", "<0.1k", "0.3k", "1.3k", "255.5k"]);
});

test("割合は 1% 未満と 0 を区別する", () => {
  assert.deepEqual(
    [formatShare(0, 100), formatShare(1, 1000), formatShare(1, 2), formatShare(0, 0)],
    ["0%", "<1%", "50%", "0%"],
  );
});

test("文面がある項目だけを、押して開けるボタンにする", () => {
  const html = render(breakdown(4020));
  assert.match(html, /<button[^>]*aria-haspopup="dialog"[^>]*>ルール<\/button>/);
  assert.doesNotMatch(html, /<button[^>]*>あなたの発言<\/button>/);
  assert.ok(html.includes("ツール定義（1個）"));
});

test("推定の断りは見出しだけに置き、空きは合計が分かるときだけ出す", () => {
  const known = render(breakdown(4020));
  assert.ok(known.includes("使用中の内訳（推定）") && !known.includes("約"));
  assert.ok(known.includes("空き") && known.includes("196.0k"));
  assert.ok(!render(breakdown(null)).includes("空き"));
});
