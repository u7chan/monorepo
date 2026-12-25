import { useState } from "react";
import { resolveContainerIconTarget } from "../../lib/containerIcon";
import { isPortReachable } from "../../lib/containerState";
import type { Container } from "../../types/container";
import { CubeIcon } from "../icons";

const ICON_FRAME_BASE =
  "mt-0.5 grid size-10 shrink-0 place-items-center overflow-hidden rounded-[10px] ring-1 ring-inset";

/**
 * コンテナ左のアイコン枠。
 * HTTPS の入口があるコンテナだけサーバー経由でアイコンを取得し、
 * 非 HTTPS・未設定・取得失敗は portal 既定アイコン（CubeIcon）に落とす。
 */
export function ContainerIcon({ container }: { container: Container }) {
  const targetUrl = resolveContainerIconTarget(container);
  const iconSrc = targetUrl ? `/api/containers/${encodeURIComponent(container.id)}/icon` : null;
  const attemptKey = iconSrc ? `${iconSrc}:${container.state}` : null;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const showImage = iconSrc !== null && failedKey !== attemptKey;
  const dimClass = isPortReachable(container.state) ? "" : "opacity-55";

  if (!showImage) {
    return (
      <span
        aria-hidden="true"
        data-icon-kind="default"
        className={`${ICON_FRAME_BASE} bg-fill text-label-2 ring-separator/30 ${dimClass}`}
      >
        <CubeIcon className="size-5" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      data-icon-kind="remote"
      className={`${ICON_FRAME_BASE} bg-surface-2 ring-separator/40 ${dimClass}`}
    >
      <img
        src={iconSrc}
        alt=""
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        onError={() => setFailedKey(attemptKey)}
        className="size-full object-contain"
      />
    </span>
  );
}
