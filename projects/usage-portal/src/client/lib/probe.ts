import type { CodexProbeConfig, CodexProbeRead, ProbeCatalog, Unauthorized, UsageSource } from "../api";

/**
 * 設定と catalog の初期取得をまとめる。未設定 (`codex: null`) は成功として扱い、
 * catalog だけが取れている状態でも設定を始められるようにする。
 */
export type ProbeLoadOutcome =
  | { kind: "unauthorized" }
  | { kind: "failed" }
  | { kind: "ok"; codex: CodexProbeConfig | null; catalog: ProbeCatalog };

export function readProbeLoad(
  config: CodexProbeRead | Unauthorized | null,
  models: ProbeCatalog | Unauthorized | null,
): ProbeLoadOutcome {
  if (config !== null && "unauthorized" in config) {
    return { kind: "unauthorized" };
  }

  if (models !== null && "unauthorized" in models) {
    return { kind: "unauthorized" };
  }

  // 片方でも取れていないときは、前回の状態をそのまま使う。
  if (config === null || models === null) {
    return { kind: "failed" };
  }

  return { kind: "ok", codex: config.value, catalog: models };
}

/**
 * 「5時間を開始」を押せるか。5h 窓が API に出ないアカウントがあるため、
 * 「開始済み」は判定しない。押しても窓は延びないので、迷ったら押せる側に倒す。
 */
export function canStartCodexWindow(input: {
  configured: boolean;
  signedIn: boolean;
  source: Pick<UsageSource, "state" | "windows" | "limitReached"> | null;
  running: boolean;
}): boolean {
  if (!input.configured || !input.signedIn || input.running) {
    return false;
  }

  const source = input.source;

  // 取得前は窓が無く、上流が使えるかも分からない。
  if (source === null || (source.state !== "ok" && source.state !== "stale")) {
    return false;
  }

  if (source.windows.length === 0 || source.limitReached) {
    return false;
  }

  // 週次しか返らないアカウントでは、その 100% が「もう使えない」を意味する。
  return source.windows.every((window) => window.usedPercent < 100);
}

/**
 * 「利用枠を取得し直す」を押せるか。サインアウトは別タブでも起こるため、読み込み済みの認証状態だけでなく、
 * カードが受け取った `not_connected` でも止める。`reauth_required` は止めない。通信の一時失敗でも出るので、
 * 取り直しで戻れる。
 */
export function canRefreshCodexUsage(input: {
  signedIn: boolean;
  source: Pick<UsageSource, "error">;
  running: boolean;
}): boolean {
  return input.signedIn && !input.running && input.source.error?.code !== "not_connected";
}

const PROBE_ERRORS: Record<string, string> = {
  not_configured: "送信の設定がありません。メニューから設定してください。",
  in_progress: "送信中です。完了までお待ちください。",
  reauth_required: "Codex にサインインし直してください。",
  invalid_key: "API キーが受け付けられませんでした。キーを登録し直してください。",
  limit_reached: "利用枠の上限に達しています。リセット後に試してください。",
  model_unavailable: "設定したモデルを使えません。設定を見直してください。",
  invalid_thinking: "設定した思考レベルを使えません。設定を見直してください。",
  invalid_model: "選んだモデルを使えません。設定を見直してください。",
  unauthorized: "セッションが切れました。もう一度 PIN を入力してください。",
  unavailable: "送信できませんでした。通信を確かめて、もう一度試してください。",
};

/** 失敗は固定文言へ寄せる。上流の本文も例外文も画面に出さない。 */
export function probeErrorMessage(error: string): string {
  return PROBE_ERRORS[error] ?? "送信できませんでした。もう一度試してください。";
}
