// 会話の全削除を他タブへ知らせる信号。BroadcastChannel を優先し、無い環境は storage イベントで代える。
import assert from "node:assert/strict";
import test from "node:test";
import {
  listenConversationReset,
  notifyConversationReset,
  type ConversationResetSignalEnv,
} from "../src/lib/conversationResetSignal";

type FakeChannel = ReturnType<NonNullable<ConversationResetSignalEnv["channel"]>>;

/** ブラウザと同じく、送信元と別のインスタンスなら同じページの購読にも届ける */
function createFakeBus(): { channel: (name: string) => FakeChannel } {
  const listeners = new Set<(event: Event) => void>();
  return {
    channel: () =>
      ({
        postMessage: (data: unknown) => {
          for (const listener of listeners) listener({ data } as unknown as Event);
        },
        close: () => {},
        addEventListener: (_type: string, listener: unknown) => listeners.add(listener as (event: Event) => void),
        removeEventListener: (_type: string, listener: unknown) => listeners.delete(listener as (event: Event) => void),
      }) as FakeChannel,
  };
}

test("BroadcastChannel があれば、他タブの通知は購読側へ届き、解除すると届かない", () => {
  const bus = createFakeBus();
  const env: ConversationResetSignalEnv = { channel: (name) => bus.channel(name) };
  let received = 0;
  const stop = listenConversationReset(() => (received += 1), env, "tab-a");
  notifyConversationReset(env, "tab-b");
  assert.equal(received, 1);
  stop();
  notifyConversationReset(env, "tab-b");
  assert.equal(received, 1);
});

test("自分のタブが送った通知は無視する (結果ダイアログを開いたまま、自分の削除でスペースを切り替えない)", () => {
  const bus = createFakeBus();
  const env: ConversationResetSignalEnv = { channel: (name) => bus.channel(name) };
  let received = 0;
  listenConversationReset(() => (received += 1), env, "tab-a");
  notifyConversationReset(env, "tab-a");
  assert.equal(received, 0);
  notifyConversationReset(env, "tab-b");
  assert.equal(received, 1);
});

test("BroadcastChannel が無い環境は、他タブが書いた storage イベントの追加だけを通知として扱う", () => {
  const handlers = new Set<(event: Event) => void>();
  const env: ConversationResetSignalEnv = {
    window: {
      addEventListener: (_type: string, listener: unknown) => handlers.add(listener as (event: Event) => void),
      removeEventListener: (_type: string, listener: unknown) => handlers.delete(listener as (event: Event) => void),
    } as never,
  };
  let received = 0;
  const stop = listenConversationReset(() => (received += 1), env, "tab-a");
  const emit = (key: string | null, newValue: string | null) =>
    handlers.forEach((handler) => handler({ key, newValue } as unknown as Event));
  emit("u7agent-conversation-reset", "tab-b:1");
  emit("u7agent-conversation-reset", null);
  emit("u7agent-conversation-reset", "tab-a:2");
  emit("other-key", "tab-b:3");
  assert.equal(received, 1);
  stop();
  assert.equal(handlers.size, 0);
});

test("storage を書けない環境でも、通知は例外にならない", () => {
  const env: ConversationResetSignalEnv = {
    storage: {
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    },
  };
  assert.doesNotThrow(() => notifyConversationReset(env, "tab-a"));
});

test("storage 経由の通知は、送信元のタブを載せた値を書いてすぐ消す (同じ値でもイベントを起こすため)", () => {
  const writes: string[] = [];
  const env: ConversationResetSignalEnv = {
    storage: {
      setItem: (key: string, value: string) => void writes.push(`set:${key}:${value.split(":")[0]}`),
      removeItem: (key: string) => void writes.push(`remove:${key}`),
    },
  };
  notifyConversationReset(env, "tab-a");
  assert.deepEqual(writes, ["set:u7agent-conversation-reset:tab-a", "remove:u7agent-conversation-reset"]);
});
