import assert from "node:assert/strict";
import test from "node:test";
import { visualViewportFit } from "../src/lib/visualViewportFit";

test("キーボードで可視領域が縮んだら、その高さと位置へ収める", () => {
  assert.deepEqual(visualViewportFit({ height: 420, offsetTop: 0, scale: 1 }, 800), { height: 420, offsetTop: 0 });
});

test("キーボードを避けて表示がスクロールしたら、その分だけ面を下げる", () => {
  assert.deepEqual(visualViewportFit({ height: 420.4, offsetTop: 96.6, scale: 1 }, 800), {
    height: 420,
    offsetTop: 97,
  });
});

test("キーボードが無ければ何も当てない（キーボードを閉じたらレイアウトが戻る）", () => {
  assert.equal(visualViewportFit({ height: 800, offsetTop: 0, scale: 1 }, 800), null);
  assert.equal(visualViewportFit({ height: 799.6, offsetTop: 0.2, scale: 1 }, 800), null);
});

test("ピンチで拡大している間は、縮尺で縮んだ高さを可視領域として扱わない", () => {
  assert.equal(visualViewportFit({ height: 400, offsetTop: 0, scale: 2 }, 800), null);
});
