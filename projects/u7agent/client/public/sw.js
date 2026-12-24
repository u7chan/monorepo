// Web 通知の表示と、押したときに会話を開く処理だけを持つ (キャッシュはしない)。仕様は docs/notifications.md が正。

/** 開いている画面が応答しないときに、読み込み直して開くまでの待ち */
const OPEN_ACK_TIMEOUT_MS = 1_000;

// 古い版が待機で残ると、届いた通知を表示できず iOS で購読が取り消されるため、すぐに切り替える
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function messageOf(event) {
  try {
    return event.data.json();
  } catch {
    // 表示しないと iOS が購読を取り消すため、読めない通知も必ず出す
    return { title: "u7agent", body: "通知が届きました。" };
  }
}

self.addEventListener("push", (event) => {
  const { title, body, tag, sessionId, spaceId } = messageOf(event);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      ...(tag ? { tag, renotify: true } : {}),
      data: { sessionId, spaceId },
    }),
  );
});

function sessionUrl({ sessionId, spaceId }) {
  if (!sessionId) return "/";
  const query = spaceId ? `?space=${encodeURIComponent(spaceId)}` : "";
  return `/s/${encodeURIComponent(sessionId)}${query}`;
}

/** 入力中の下書きを消さないよう、開いている画面には読み込み直さずに会話を開かせる */
function askToOpen(client, data) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(false), OPEN_ACK_TIMEOUT_MS);
    port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    client.postMessage({ type: "u7agent:open-session", ...data }, [port2]);
  });
}

async function openSession(data) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const app = windows.find((client) => client.visibilityState === "visible") ?? windows[0];
  if (!app) return self.clients.openWindow(sessionUrl(data));
  const focused = await app.focus();
  if (!data.sessionId || (await askToOpen(focused, data))) return focused;
  return focused.navigate(sessionUrl(data));
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openSession(event.notification.data ?? {}));
});
