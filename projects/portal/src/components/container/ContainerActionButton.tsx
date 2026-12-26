import { useEffect, useState } from "react";
import { getContainerAction, type ContainerAction } from "../../lib/containerState";
import type { Container } from "../../types/container";
import { ConfirmSheet } from "../ConfirmSheet";
import { PlayIcon, StopIcon } from "../icons";
import { Spinner } from "../Spinner";

/**
 * 起動 / 停止ボタン。停止だけは不可逆なので、押したところで確認シートを出す。
 * window.confirm をやめた理由は、ダイアログが対象のコンテナから切り離されて
 * 「何を止めるのか」が読み返せないこと。シートのタイトルに対象の名前を入れて示す。
 */
function ContainerActionButton({
  action,
  container,
  pending,
  onAction,
}: {
  action: ContainerAction;
  container: Container;
  pending: boolean;
  onAction: (action: ContainerAction) => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isStart = action === "start";

  // ポーリングでコンテナの状態が変わると action が入れ替わる。開いたままの確認が
  // 次に running へ戻ったとき勝手に開かないよう、action が変わったら閉じる。
  useEffect(() => {
    setConfirmOpen(false);
  }, [action]);

  const label = isStart ? "Start" : "Stop";
  const pendingLabel = isStart ? "Starting" : "Stopping";

  const handleClick = () => {
    if (isStart) {
      onAction("start");
      return;
    }
    setConfirmOpen(true);
  };

  return (
    <>
      <button
        type="button"
        disabled={pending}
        aria-haspopup={isStart ? undefined : "dialog"}
        onClick={handleClick}
        className={[
          "hit-area inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-fill px-4",
          "text-subhead font-semibold transition-[background-color,scale] duration-150 ease-ios",
          "can-hover:hover:bg-fill-strong active:scale-[0.97] active:bg-fill-strong",
          "disabled:cursor-not-allowed disabled:opacity-60",
          pending ? "text-label-2" : "text-label",
        ].join(" ")}
      >
        {pending ? (
          <Spinner />
        ) : isStart ? (
          <PlayIcon className="size-3.5" />
        ) : (
          <StopIcon className="size-3.5" />
        )}
        <span>{pending ? pendingLabel : label}</span>
      </button>

      {/* 状態が変わって Start に切り替わったら、停止確認は残さない */}
      {!isStart && (
        <ConfirmSheet
          open={confirmOpen}
          title={`Stop ${container.name}?`}
          description="Its ports close immediately and open connections are dropped."
          confirmLabel="Stop"
          pending={pending}
          onConfirm={() => {
            setConfirmOpen(false);
            onAction("stop");
          }}
          onClose={() => setConfirmOpen(false)}
        />
      )}
    </>
  );
}

interface ContainerActionSlotProps {
  container: Container;
  pendingAction?: ContainerAction | null;
  onAction?: (container: Container, action: ContainerAction) => void;
}

export function ContainerActionSlot({
  container,
  pendingAction,
  onAction,
}: ContainerActionSlotProps) {
  const [deleting, setDeleting] = useState(false);
  const action = getContainerAction(container.state);

  if (!action || !onAction) {
    return null;
  }

  return (
    <div className="flex items-center gap-2">
      {pendingAction === "delete" ? (
        <span className="flex items-center gap-2 text-subhead text-label-2">
          <Spinner />
          Deleting
        </span>
      ) : (
        <ContainerActionButton
          action={action}
          container={container}
          pending={!!pendingAction}
          onAction={(next) => onAction(container, next)}
        />
      )}
      {container.state === "exited" && (
        <>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={`Delete ${container.name}`}
            disabled={!!pendingAction}
            className="inline-flex size-10 items-center justify-center rounded-full text-label-2 can-hover:hover:bg-fill can-hover:hover:text-dead disabled:opacity-50"
            onClick={() => setDeleting(true)}
          >
            <svg
              aria-hidden="true"
              width="19"
              height="19"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            >
              <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
            </svg>
          </button>
          {deleting && (
            <ConfirmSheet
              key={container.id}
              open
              title={`Delete ${container.name}?`}
              description="Files stored inside this container will be permanently lost. Images and volumes will be kept."
              confirmationName={container.name}
              confirmLabel="Delete"
              pending={!!pendingAction}
              onClose={() => setDeleting(false)}
              onConfirm={() => {
                setDeleting(false);
                onAction(container, "delete");
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
