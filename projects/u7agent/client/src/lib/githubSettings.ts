/** 設定 → GitHub の文言と入力規則。保存の可否の正は server/src/github-settings.ts */
import type { GithubSettingsResponse } from "../types";

export const GITHUB_PIN_LENGTH = 6;
export const GITHUB_INSTALLATIONS_URL = "https://github.com/settings/installations";

export const GITHUB_SETTINGS_NOTE = "GitHub App は、会話から PR を作るために使います。";
export const GITHUB_SETTINGS_LOAD_ERROR = "GitHub の設定を読み込めませんでした。";
export const GITHUB_PIN_SAVED_NOTE = "承認用の PIN を設定しました。";
export const GITHUB_APP_SAVED_NOTE = "GitHub App を登録しました。使うリポジトリを選んでください。";
export const GITHUB_APP_DELETED_NOTE = "GitHub App の登録を消しました。GitHub 側の App は残っています。";
export const GITHUB_PUBLISH_ENABLED_NOTE =
  "会話からの GitHub 利用を有効にしました。会話ごとに、入力欄の上のボタンでオンにします。";
export const GITHUB_PUBLISH_DISABLED_NOTE = "会話からの GitHub 利用を止めました。承認待ちのカードも無効になりました。";
export const GITHUB_RELAY_MISSING_NOTE =
  "GitHub 中継が設定されていません。登録はできますが、接続の確認と PR の作成には中継の配備が要ります。";
export const GITHUB_NOT_REGISTRABLE_NOTE =
  "鍵を暗号化して保存できないため、登録できません。master key（U7AGENT_SECRET_MASTER_KEY）とランタイムの状態を確認してください。";

export const GITHUB_APP_DELETE_CONFIRM = {
  kind: "confirm" as const,
  title: "GitHub App の登録を消す",
  subject: { label: "この操作で消えるもの", value: "u7agent に保存した App ID と秘密鍵" },
  body: ["GitHub 側の App とインストールは残ります。不要なら GitHub の画面で削除してください。"],
  confirmLabel: "登録を消す",
  danger: true,
};

/** App のインストール先とリポジトリを選ぶ画面。名前が分からない間は一覧へ送る */
export function githubInstallUrl(slug: string | null | undefined): string {
  return slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : GITHUB_INSTALLATIONS_URL;
}

/** 登録済みの App に権限を足す画面。App は個人のアカウントに作る */
export function githubPermissionsUrl(slug: string): string {
  return `https://github.com/settings/apps/${encodeURIComponent(slug)}/permissions`;
}

/** 入力や貼り付けから PIN の数字だけを取り出す。全角の数字も受ける */
export function pinDigits(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[^0-9]/g, "")
    .slice(0, GITHUB_PIN_LENGTH);
}

export const isCompletePin = (pin: string): boolean => pin.length === GITHUB_PIN_LENGTH;

export function newPinProblem(pin: string, repeated: string): string | undefined {
  if (!isCompletePin(pin)) return `PIN は数字 ${GITHUB_PIN_LENGTH} 桁にしてください`;
  return pin === repeated ? undefined : "確認用の PIN が一致しません";
}

export function githubStatusBadge(settings: GithubSettingsResponse): { label: string; tone: "ok" | "warn" | "muted" } {
  if (!settings.app) return { label: "未登録", tone: "muted" };
  return settings.keyAvailable ? { label: "登録済み", tone: "ok" } : { label: "鍵を利用できません", tone: "warn" };
}

/** 有効にできない理由。サーバーは使う直前にも確かめる */
export function githubPublishBlocked(settings: GithubSettingsResponse): string | undefined {
  if (!settings.relayConfigured) return "GitHub 中継の配備が要ります。";
  if (!settings.app || !settings.keyAvailable) return "先に GitHub App を登録してください。";
  return settings.pinSet ? undefined : "先に承認用の PIN を設定してください。";
}

/**
 * GitHub から戻ったときの受け渡し。`code` は鍵と引き換えられるので、履歴に残さないよう
 * 読んだ側が `rest` で URL を置き換える。
 */
export function manifestReturn(search: string): { code: string; state: string; rest: string } | null {
  const query = new URLSearchParams(search);
  const [code, state] = [query.get("code"), query.get("state")];
  if (!code || !state) return null;
  query.delete("code");
  query.delete("state");
  const rest = query.toString();
  return { code, state, rest: rest === "" ? "" : `?${rest}` };
}
