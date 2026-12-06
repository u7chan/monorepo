import assert from "node:assert/strict";
import test from "node:test";
import { advanceEpoch } from "../src/lib/invalidationEpoch";

test("世代: key が変わるたびに進み、同じ値へ戻っても戻らない (A→B→A)", () => {
  const a = { key: "a", epoch: 0 };
  const b = advanceEpoch(a, "b");
  const backToA = advanceEpoch(b, "a");
  assert.equal(b.epoch, 1);
  assert.equal(backToA.epoch, 2);
  assert.notEqual(backToA.epoch, a.epoch, "最初の A の世代へ戻ると、古い要求が現在のものに見える");
});

test("世代: 同じ key の再描画では進めず、同じ state の参照を返す", () => {
  const state = { key: "a", epoch: 3 };
  assert.equal(advanceEpoch(state, "a"), state);
});
