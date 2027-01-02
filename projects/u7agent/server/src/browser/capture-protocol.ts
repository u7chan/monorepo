/** 撮影プロセス (capture.ts) と、それを起動するサンドボックスのサービスが共有する契約と上限 */

/** サムネイルと同じ 16:10。切り抜かずに保存できる */
export const CAPTURE_VIEWPORT = { width: 1280, height: 800 } as const;

export const CAPTURE_DEADLINE_MS = 45_000;
export const CAPTURE_READY_TIMEOUT_MS = 15_000;

/** 読み込みの後に描画する SPA や、表示時のアニメーションを待つ時間 */
export const CAPTURE_SETTLE_MS = 1_500;

export const CAPTURE_MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/** `left_site` はページが自分で別の場所へ移動した、`unrestricted` は隔離を確かめられず開かなかったことを表す */
export type CaptureFailure = "busy" | "timeout" | "left_site" | "unrestricted" | "failed";

export interface CaptureOutput {
  /** PNG の base64 */
  image: string;
  /** ページが外部へ通信しようとして拒否された。見た目が公開先と違うことがある */
  externalBlocked: boolean;
}
