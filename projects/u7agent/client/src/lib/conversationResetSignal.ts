/**
 * 会話の全削除を、同じオリジンの他タブへ知らせる。伝えるのは「消えた」という事実だけで、一覧の中身は
 * 各タブがサーバーから取り直す。BroadcastChannel を使えない環境は storage イベントで代える。
 */
const NAME = "u7agent-conversation-reset";

/** BroadcastChannel は同じページの別インスタンスにも届くため、自分の通知は送信元のタブで捨てる (docs/conversations-data.md) */
const TAB_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

export type ConversationResetSignalEnv = {
  channel?: (
    name: string,
  ) => Pick<BroadcastChannel, "postMessage" | "close" | "addEventListener" | "removeEventListener">;
  storage?: Pick<Storage, "setItem" | "removeItem"> | null;
  window?: Pick<Window, "addEventListener" | "removeEventListener">;
};

function browserEnv(): ConversationResetSignalEnv {
  return {
    ...(typeof BroadcastChannel === "undefined" ? {} : { channel: (name: string) => new BroadcastChannel(name) }),
    storage: typeof localStorage === "undefined" ? null : localStorage,
    window: typeof window === "undefined" ? undefined : window,
  };
}

export function notifyConversationReset(env: ConversationResetSignalEnv = browserEnv(), tabId = TAB_ID): void {
  if (env.channel) {
    const channel = env.channel(NAME);
    channel.postMessage(tabId);
    channel.close();
    return;
  }
  try {
    // 値が同じだと storage イベントが起きないため、毎回違う値を書いてすぐ消す
    env.storage?.setItem(NAME, `${tabId}:${Date.now()}`);
    env.storage?.removeItem(NAME);
  } catch {
    // 保存先が使えない環境では通知を諦める (他タブは次のポーリングで追随する)
  }
}

/** 解除関数を返す。このタブ自身が送った通知は無視する */
export function listenConversationReset(
  onReset: () => void,
  env: ConversationResetSignalEnv = browserEnv(),
  tabId = TAB_ID,
): () => void {
  if (env.channel) {
    const channel = env.channel(NAME);
    const listener = (event: Event) => {
      if ((event as MessageEvent).data !== tabId) onReset();
    };
    channel.addEventListener("message", listener);
    return () => {
      channel.removeEventListener("message", listener);
      channel.close();
    };
  }
  const target = env.window;
  if (!target) return () => {};
  const listener = (event: Event) => {
    const { key, newValue } = event as StorageEvent;
    if (key === NAME && newValue !== null && !newValue.startsWith(`${tabId}:`)) onReset();
  };
  target.addEventListener("storage", listener);
  return () => target.removeEventListener("storage", listener);
}
