import assert from "node:assert/strict";

import test from "node:test";
import { composerAction } from "../src/lib/composerAction";

/** 保留なしの既定入力 (各テストは見たい軸だけを差し替える) */
const base = {
  stopVisible: true,
  hasInput: false,
  stopPrimaryHeld: false,
  voicePhase: "idle" as const,
};

test("実行中でなければ送信を出す", () => {
  // 停止できる状態でないときに ■ を出すと、押しても何も起きないボタンになる
  assert.equal(composerAction({ ...base, stopVisible: false, hasInput: true }), "send");
  assert.equal(composerAction({ ...base, stopVisible: false, hasInput: false }), "send");
});

test("実行中で入力が空なら停止を主スロットへ入れる", () => {
  assert.equal(composerAction(base), "stop");
});

test("実行中でも入力があれば送信だけを出す", () => {
  // 送信と停止を 1 スロットで兼ね、文字を打ち始めた瞬間にボタンが増えるレイアウトずれを起こさない
  assert.equal(composerAction({ ...base, hasInput: true }), "send");
});

test("送信直後の保留中は停止へ切り替えない", () => {
  // 送信で本文が消えた描画で即 ↑ が ■ へ変わると、二度押しが停止に届いて実行と待機キューが落ちる
  assert.equal(composerAction({ ...base, stopPrimaryHeld: true }), "send");
  assert.equal(composerAction({ ...base, stopVisible: false, stopPrimaryHeld: true }), "send");
});

test("録音の終了直後の保留中も停止へ切り替えない", () => {
  // What: `stopPrimaryHeld` は送信直後 (sendHold) と録音の終了直後 (voiceHold) の両方で立つ。
  // 取消 / 確定の二度押しが run を落とさないよう、保留が解けるまで ■ にしない
  assert.equal(composerAction({ ...base, stopVisible: true, hasInput: false, stopPrimaryHeld: true }), "send");
  assert.equal(composerAction({ ...base, stopVisible: true, hasInput: false, stopPrimaryHeld: false }), "stop");
});

test("接続中・録音中・確定待ちは主スロットを音声の操作へ譲る", () => {
  // What: 音声の操作中は ↑ も ■ も出さない（入力の有無や実行中かで出し分けない）
  for (const stopVisible of [false, true]) {
    for (const hasInput of [false, true]) {
      assert.equal(composerAction({ ...base, stopVisible, hasInput, voicePhase: "connecting" }), "voiceCancel");
      assert.equal(composerAction({ ...base, stopVisible, hasInput, voicePhase: "recording" }), "voiceStop");
      assert.equal(composerAction({ ...base, stopVisible, hasInput, voicePhase: "finalizing" }), "voiceFinalizing");
    }
  }
});

test("音声が待機へ戻れば送信 / 停止の出し分けへ戻る", () => {
  assert.equal(composerAction({ ...base, voicePhase: "idle" }), "stop");
  assert.equal(composerAction({ ...base, hasInput: true, voicePhase: "idle" }), "send");
  assert.equal(composerAction({ ...base, stopVisible: false, voicePhase: "idle" }), "send");
});
