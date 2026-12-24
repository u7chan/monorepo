import type { Context } from "hono";
import type { NotificationService } from "../notifications";
import type { PushDeviceBody, PushSubscriptionBody, PushViewingBody, UpdateNotificationsBody } from "../schema";

export function createNotificationRoutes({ notifications }: { notifications: NotificationService }) {
  return {
    /** 保存済み URL とその断片は返さない (保存の有無と復号の状態だけ) */
    get: (c: Context) => c.json(notifications.settings()),

    update: (c: Context, body: UpdateNotificationsBody) => c.json(notifications.save(body)),

    /** 保存済み設定で 1 通。失敗も結果として 200 で返す (アプリ側のエラーだけ 4xx) */
    test: async (c: Context) => c.json(await notifications.test()),

    ensurePushKey: (c: Context) => c.json(notifications.push.ensureKey()),

    subscribePush: (c: Context, body: PushSubscriptionBody) => c.json(notifications.push.subscribe(body)),

    unsubscribePush: (c: Context, { id }: PushDeviceBody) => {
      notifications.push.unsubscribe(id);
      return c.json({ ok: true });
    },

    testPush: async (c: Context, { id }: PushDeviceBody) => c.json(await notifications.push.test(id)),

    setPushViewing: (c: Context, { id, sessionId, viewing }: PushViewingBody) => {
      notifications.push.setViewing(id, sessionId, viewing);
      return c.json({ ok: true });
    },
  };
}
