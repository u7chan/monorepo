import type { PushDevice } from "../../hooks/usePushDevice";
import { resultMetaLabel } from "../../lib/notifications";
import { pushBlockerNote, pushResultView } from "../../lib/webPush";
import type { PushStatus } from "../../types";
import { CheckIcon, RunSpinnerIcon, WarningIcon } from "../icons";
import { ToggleSwitch } from "../ToggleSwitch";
import { NotificationCard } from "./NotificationCard";

/** この端末の Web 通知。ほかの設定と違い、切り替えるとその場で反映する */
export function WebPushCard({ status, device }: { status: PushStatus; device: PushDevice }) {
  const { blocker, enabled, busy, testing, error, lastResult } = device;
  const view = pushResultView(lastResult);
  const others = status.devices.length - (enabled ? 1 : 0);
  const cannotEnable = blocker !== null || !status.supported;
  return (
    <NotificationCard
      title="Web 通知（この端末）"
      action={
        <ToggleSwitch
          checked={enabled}
          label={enabled ? "有効" : "無効"}
          ariaLabel="この端末の Web 通知"
          disabled={busy || testing || (cannotEnable && !enabled)}
          onChange={(next) => void device.setEnabled(next)}
        />
      }
    >
      <p className="text-2xs leading-relaxed text-ink-ghost">
        このブラウザへ通知を直接送ります。端末ごとの設定で、切り替えるとすぐに反映されます。Discord
        と両方を有効にすると、両方に届きます。会話を表示している間は、その端末の Web 通知だけ止めます。
      </p>
      {blocker ? <p className="text-2xs leading-relaxed text-warn">{pushBlockerNote(blocker)}</p> : null}
      {!blocker && status.errorMessage ? (
        <p role="alert" className="text-2xs leading-relaxed text-warn">
          {status.errorMessage}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-2xs leading-relaxed text-warn">
          {error}
        </p>
      ) : null}
      {others > 0 ? <p className="text-2xs text-ink-muted">ほかに {others} 台の端末で有効です。</p> : null}
      {enabled ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-quiet" disabled={busy || testing} onClick={() => void device.test()}>
            {testing ? <RunSpinnerIcon /> : null}
            {testing ? "送信中…" : "この端末へテスト送信"}
          </button>
        </div>
      ) : null}
      {lastResult && view && !testing ? (
        <div className="grid gap-1 border-t border-line pt-2 text-2xs">
          <div className="text-ink-muted">直近の結果 {resultMetaLabel(lastResult)}</div>
          <div className={view.ok ? "flex items-start gap-1.5 text-ok" : "flex items-start gap-1.5 text-warn"}>
            <span className="mt-0.5">{view.ok ? <CheckIcon /> : <WarningIcon />}</span>
            <span className="min-w-0 break-words">{view.headline}</span>
          </div>
        </div>
      ) : null}
    </NotificationCard>
  );
}
