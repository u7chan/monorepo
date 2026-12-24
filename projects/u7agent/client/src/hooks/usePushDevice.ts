import { useCallback, useEffect, useRef, useState } from "react";
import { ensurePushKey, reportPushViewing, subscribePush, testPush, unsubscribePush } from "../api/settings";
import { messageFor } from "../lib/errors";
import {
  currentPushDevice,
  openSessionRequest,
  pushBlocker,
  pushDeviceId,
  subscribedWithKey,
  type OpenSessionRequest,
  type PushBlocker,
} from "../lib/webPush";
import type { NotificationsResponse } from "../types";

/** サーバーの表示中の期限 (15 秒) より短くする */
const VIEWING_REPORT_MS = 10_000;
const PERMISSION_DENIED_NOTE = "通知が許可されていません。ブラウザか端末の設定で許可してください。";

function detectBlocker(): PushBlocker | null {
  // iPadOS は Mac を名乗るため、タッチの有無で見分ける
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const apis = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return pushBlocker({ secureContext: window.isSecureContext, apis, ios });
}

async function pushManager(): Promise<PushManager> {
  // 登録に失敗すると ready は解決しないため、先に register の成否を見る
  await navigator.serviceWorker.register("/sw.js");
  return (await navigator.serviceWorker.ready).pushManager;
}

async function registerSubscription(subscription: PushSubscription): Promise<string> {
  const { endpoint, keys } = subscription.toJSON();
  const { id } = await subscribePush({
    endpoint: endpoint ?? "",
    keys: { p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" },
  });
  return id;
}

/** 新しく購読する。前の購読は失効や鍵違いがあり得るため使い回さない */
async function createSubscription(manager: PushManager, publicKey: string): Promise<string> {
  await (await manager.getSubscription())?.unsubscribe();
  const subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  try {
    return await registerSubscription(subscription);
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
}

/** この端末の Web 通知。切替は下書きを通さず、その場で反映する (購読はブラウザ側の状態のため) */
export function usePushDevice(settings: NotificationsResponse | null, refresh: () => Promise<void>) {
  const [blocker] = useState(detectBlocker);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const restoredRef = useRef(false);
  const device = currentPushDevice(settings, deviceId);
  const publicKey = settings?.push.publicKey ?? null;

  // 前に有効にした端末を起動時に登録し直す (サーバー側だけ消えた・鍵が変わった場合もここで戻る)
  useEffect(() => {
    if (blocker || !publicKey || restoredRef.current) return;
    restoredRef.current = true;
    void (async () => {
      try {
        const manager = await pushManager();
        const existing = await manager.getSubscription();
        if (!existing) return;
        setDeviceId(
          subscribedWithKey(existing.options.applicationServerKey, publicKey)
            ? await registerSubscription(existing)
            : await createSubscription(manager, publicKey),
        );
        await refresh();
      } catch {
        // 復元できなければ「無効」と出る。利用者が有効にし直したときに理由を出す
      }
    })();
  }, [blocker, publicKey, refresh]);

  // 別のタブで切り替えると購読も変わる。登録はせず照合だけにする (登録すると、失効で外れた端末が戻る)
  const deviceIds = (settings?.push.devices ?? [])
    .map(({ id }) => id)
    .sort()
    .join();
  useEffect(() => {
    if (blocker || !publicKey) return;
    let current = true;
    void (async () => {
      try {
        const subscription = await (await pushManager()).getSubscription();
        const id = subscription ? await pushDeviceId(subscription.endpoint) : null;
        if (current) setDeviceId(id);
      } catch {
        // 照合できない間は、直前の状態を保つ
      }
    })();
    return () => {
      current = false;
    };
  }, [blocker, publicKey, deviceIds]);

  const setEnabled = useCallback(
    async (enabled: boolean): Promise<void> => {
      setBusy(true);
      setError("");
      restoredRef.current = true;
      try {
        if (enabled) {
          // iOS はタップの処理の中でしか許可を求められないため、通信より先に呼ぶ
          if ((await Notification.requestPermission()) !== "granted") {
            setError(PERMISSION_DENIED_NOTE);
            return;
          }
          const key = await ensurePushKey();
          setDeviceId(await createSubscription(await pushManager(), key.publicKey));
        } else {
          await (await (await pushManager()).getSubscription())?.unsubscribe();
          if (deviceId) await unsubscribePush(deviceId);
          setDeviceId(null);
        }
        await refresh();
      } catch (cause) {
        setError(`Web 通知の設定を変更できませんでした。${messageFor(cause)}`);
      } finally {
        setBusy(false);
      }
    },
    [deviceId, refresh],
  );

  const test = useCallback(async (): Promise<void> => {
    if (!deviceId) return;
    setTesting(true);
    setError("");
    try {
      const result = await testPush(deviceId);
      // 失効した端末はサーバーの一覧から消え、直近結果にも残らないため、理由をここで出す
      if (result.status === 404 || result.status === 410) setError(result.message ?? "");
      await refresh();
    } catch (cause) {
      setError(`テスト送信に失敗しました。${messageFor(cause)}`);
    } finally {
      setTesting(false);
    }
  }, [deviceId, refresh]);

  return {
    blocker,
    enabled: device !== undefined,
    deviceId: device?.id ?? null,
    lastResult: device?.lastResult,
    busy,
    testing,
    error,
    setEnabled,
    test,
  };
}

export type PushDevice = ReturnType<typeof usePushDevice>;

/** 表示中の会話をサーバーへ知らせ、この端末への通知を止める。途切れたらサーバーが期限で戻す */
export function usePushViewingReport(deviceId: string | null, sessionId: string): void {
  useEffect(() => {
    if (!deviceId || !sessionId) return;
    let reported = false;
    const report = (viewing: boolean) => {
      if (!viewing && !reported) return;
      reported = viewing;
      void reportPushViewing({ id: deviceId, sessionId, viewing }).catch(() => {});
    };
    const sync = () => report(document.visibilityState === "visible");
    sync();
    const timer = window.setInterval(sync, VIEWING_REPORT_MS);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      report(false);
    };
  }, [deviceId, sessionId]);
}

/** 通知を押したときに、開いている画面で会話を開く */
export function useOpenSessionFromPush(open: (request: OpenSessionRequest) => void): void {
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const { serviceWorker } = navigator;
    const onMessage = (event: MessageEvent) => {
      const request = openSessionRequest(event.data);
      if (!request) return;
      event.ports[0]?.postMessage("ok");
      openRef.current(request);
    };
    serviceWorker.addEventListener("message", onMessage);
    return () => serviceWorker.removeEventListener("message", onMessage);
  }, []);
}
