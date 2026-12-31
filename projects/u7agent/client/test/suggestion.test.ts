// 定型プロンプトのチップの純関数。送信本文の組み立て、チップを持つ範囲 (捨てる契機)、
// backspace で外すかの判定を固定する (どれも実 DOM を要さない規則で、Composer / App から呼ぶ正はこの module に置く)。
import assert from "node:assert/strict";
import test from "node:test";
import {
  shouldClearSuggestionOnBackspace,
  suggestionScopeChange,
  suggestionSendText,
  suggestionTitleSource,
  type SuggestionKeyState,
  type SuggestionScope,
} from "../src/lib/suggestion";
import { knownSkillOf } from "../src/lib/sessionSkills";

const known = (name: string) => name !== "old";

const backspace = (overrides: Partial<SuggestionKeyState> = {}): SuggestionKeyState => ({
  key: "Backspace",
  isComposing: false,
  keyCode: 8,
  selectionStart: 0,
  selectionEnd: 0,
  ...overrides,
});

const scope = (overrides: Partial<SuggestionScope> = {}): SuggestionScope => ({
  agentId: "agent-general",
  selectionSeq: 0,
  sessionId: "",
  ...overrides,
});

test("本文の組み立て: 本文が空なら prompt だけを送る", () => {
  assert.equal(suggestionSendText("壁打ちを手伝って。", "", known), "壁打ちを手伝って。");
  assert.equal(suggestionSendText("壁打ちを手伝って。", "   \n ", known), "壁打ちを手伝って。");
});

test("本文の組み立て: 本文があれば prompt の後ろに空行を挟んで足す", () => {
  assert.equal(
    suggestionSendText("壁打ちを手伝って。", "テーマは猫のゲーム", known),
    "壁打ちを手伝って。\n\nテーマは猫のゲーム",
  );
});

test("本文の組み立て: 本文の前後の空白は落とし、途中の改行は残す", () => {
  assert.equal(suggestionSendText("prompt", "  1 行目\n2 行目  ", known), "prompt\n\n1 行目\n2 行目");
});

test("本文の組み立て: 本文の先頭のスキルは、発動するよう prompt より前へ出す", () => {
  assert.equal(suggestionSendText("prompt", "/skill:writer 本文", known), "/skill:writer prompt\n\n本文");
  assert.equal(suggestionSendText("prompt", "/skill:a /skill:writer", known), "/skill:a /skill:writer prompt");
  assert.equal(
    suggestionSendText("/skill:serve 固定", "/skill:writer 本文", known),
    "/skill:serve /skill:writer 固定\n\n本文",
    "prompt 側のスキルも続けて発動する",
  );
  assert.equal(
    suggestionSendText("/skill:serve 固定", "/skill:old 本文", known),
    "/skill:serve 固定\n\n/skill:old 本文",
    "未知の名前を前へ出して prompt 側の発動を止めない",
  );
  assert.equal(suggestionSendText("/skill:serve", "/skill:writer 本文", known), "/skill:serve /skill:writer\n\n本文");
  assert.equal(
    suggestionSendText("/skill:old 固定", "/skill:writer 本文", known),
    "/skill:writer /skill:old 固定\n\n本文",
    "prompt 側の未知の名前で、選んだスキルの発動を止めない",
  );
});

test("本文の組み立て: 一覧の読み込み中と取得失敗でも、prompt 側のスキルの発動を止めない", () => {
  for (const state of [{ status: "loading" }, { status: "error", message: "503" }] as const) {
    assert.equal(
      suggestionSendText("/skill:serve 固定", "/skill:old 本文", knownSkillOf(state)),
      "/skill:serve /skill:old 固定\n\n本文",
      state.status,
    );
  }
});

test("タイトル用の本文: チップを結合する前の入力を trim して返す", () => {
  // 送信本文 (suggestionSendText) とは別に渡し、タイトルが定型プロンプトの先頭で埋まらないようにする
  assert.equal(suggestionTitleSource("  ログイン画面の改善  "), "ログイン画面の改善");
  // 本文が無ければ渡さず、サーバーに従来の判定 (定型プロンプト / スキル名) をさせる
  assert.equal(suggestionTitleSource("   \n "), undefined);
});

test("本文の組み立て: prompt が空なら本文だけを送る (行頭に空行を作らない)", () => {
  assert.equal(suggestionSendText("", "本文", known), "本文");
  assert.equal(suggestionSendText("", "  ", known), "");
});

test("範囲: 未作成チャットの添付が会話を暗黙に作っただけではチップを残す", () => {
  // 添付は ensureSession で会話を作り、会話 id だけが "" から新しい id へ変わる。利用者は会話を選んでおらず、
  // 添付とチップは同じ下書きのものなので、別の行のまま共存させる
  assert.equal(suggestionScopeChange(scope({ sessionId: "" }), scope({ sessionId: "s1" })), "keep");
});

test("範囲: 利用者が別の会話を開いたらチップを捨てる", () => {
  assert.equal(
    suggestionScopeChange(scope({ sessionId: "s1", selectionSeq: 0 }), scope({ sessionId: "s2", selectionSeq: 1 })),
    "drop",
  );
});

test("範囲: 新規チャット (会話 id が変わらない選び直し) でも捨てる", () => {
  assert.equal(
    suggestionScopeChange(scope({ sessionId: "s1", selectionSeq: 0 }), scope({ sessionId: "s1", selectionSeq: 1 })),
    "drop",
  );
});

test("範囲: エージェントを切り替えたらチップを捨てる", () => {
  assert.equal(
    suggestionScopeChange(scope({ agentId: "agent-general" }), scope({ agentId: "agent-zundamon" })),
    "drop",
  );
});

test("範囲: 同じ範囲では捨てない", () => {
  assert.equal(suggestionScopeChange(scope(), scope()), "keep");
});

test("範囲: 利用操作なしに会話 id が別の値へ移ったら持ち越さない", () => {
  // 世代が同じでも "" 起点でない移りは想定外。下書きを持ち越さない側に倒す
  assert.equal(suggestionScopeChange(scope({ sessionId: "s1" }), scope({ sessionId: "s2" })), "drop");
});

test("backspace: 本文の先頭 (位置 0・選択なし) で外す", () => {
  assert.equal(shouldClearSuggestionOnBackspace(backspace()), true);
});

test("backspace: 位置 0 以外と、テキストを選択しているときは外さない", () => {
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ selectionStart: 1, selectionEnd: 1 })), false);
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ selectionStart: 0, selectionEnd: 3 })), false);
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ selectionStart: null, selectionEnd: null })), false);
});

test("backspace: IME の変換中は外さない (isComposing / keyCode 229)", () => {
  // key を見ない判定を通す。Enter 用の helper が key で絞られても、この 2 つは backspace 側で固定する
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ isComposing: true })), false);
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ keyCode: 229 })), false);
});

test("backspace: Backspace 以外のキーでは外さない", () => {
  // 本文の全選択 → Delete はテキストだけを消す (チップは本文の左にあるので選択の外)
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ key: "Delete", keyCode: 46 })), false);
  assert.equal(shouldClearSuggestionOnBackspace(backspace({ key: "a", keyCode: 65 })), false);
});
