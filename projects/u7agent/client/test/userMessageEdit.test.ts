import assert from "node:assert/strict";
import test from "node:test";
import type { Bubble } from "../src/lib/chatTypes";
import { editableUserMessageOf } from "../src/lib/userMessageEdit";

function user(id: number, text: string, extra: Partial<Bubble> = {}): Bubble {
  return { id, role: "user", text, tools: [], skillLoads: [], ...extra };
}

function assistant(id: number, text: string): Bubble {
  return { id, role: "assistant", text, tools: [], skillLoads: [] };
}

test("最後の送信済み user バブルの本文を返す", () => {
  const target = editableUserMessageOf([
    user(1, "前の依頼", { sendId: "send-1" }),
    assistant(2, "前の応答"),
    user(3, "途中送信", { sendId: "send-2" }),
    assistant(4, "応答"),
  ]);
  assert.deepEqual(target, { bubbleId: 3, sendId: "send-2", text: "途中送信" });
});

test("添付・未送信・待機中・送信IDなしは対象外にし、手前の user へ戻らない", () => {
  assert.equal(
    editableUserMessageOf([
      user(1, "前の依頼", { sendId: "send-1" }),
      user(2, "添付あり", {
        sendId: "send-2",
        text: "添付あり\n\n<attached_files>\n- /tmp/a.png\n</attached_files>",
      }),
    ]),
    undefined,
  );
  assert.equal(editableUserMessageOf([user(1, "未送信", { sendId: "send-1", unsent: true })]), undefined);
  assert.equal(editableUserMessageOf([user(1, "待機", { sendId: "send-1", queued: true })]), undefined);
  assert.equal(editableUserMessageOf([user(1, "送信IDなし")]), undefined);
});

test("文脈リセット前の user は対象にせず、リセット後の最後の送信だけを返す", () => {
  assert.equal(editableUserMessageOf([user(1, "リセット前", { sendId: "send-1", context: "reset" })]), undefined);
  assert.deepEqual(
    editableUserMessageOf([
      user(1, "リセット前", { sendId: "send-1", context: "reset" }),
      user(2, "リセット後", { sendId: "send-2" }),
    ]),
    { bubbleId: 2, sendId: "send-2", text: "リセット後" },
  );
});

test("スキル呼び出しは引数だけではなくコマンド形へ戻す", () => {
  const text = '<skill name="writer" location="/tmp/SKILL.md">\n本文\n</skill>\n\n3行で書いて';
  assert.deepEqual(editableUserMessageOf([user(1, text, { sendId: "send-1" })]), {
    bubbleId: 1,
    sendId: "send-1",
    text: "/skill:writer 3行で書いて",
  });
});

test("複数のスキル呼び出しもすべてコマンド形へ戻す", () => {
  const text = [
    '<skill name="writer" location="/tmp/a/SKILL.md">',
    "本文 A",
    "</skill>",
    "",
    '<skill name="reviewer" location="/tmp/b/SKILL.md">',
    "本文 B",
    "</skill>",
    "",
    "3行で書いて",
  ].join("\n");
  assert.deepEqual(editableUserMessageOf([user(1, text, { sendId: "send-1" })]), {
    bubbleId: 1,
    sendId: "send-1",
    text: "/skill:writer /skill:reviewer 3行で書いて",
  });
});
