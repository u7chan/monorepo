/**
 * 設定 → モデルの表示変換。保存先 (managed) と実効値 (auth.source) と未反映 (degraded) は
 * 混ぜず、案内文はそのカードで押せる回復操作と一致させる (docs/model-settings.md)。
 */
import type {
  Health,
  ModelCatalogRefreshResponse,
  ModelMutationResponse,
  ModelRef,
  ModelsSettingsResponse,
  OAuthLoginSelect,
  OAuthLoginState,
  ProviderAuthSetting,
  RuntimeModelsResponse,
  SessionSummary,
  ThinkingLevel,
} from "../types";
import type { ConfirmRequest } from "./confirmDialog";
import { messageFor } from "./errors";

/** サーバーの検証と同じ境界。クライアントでも保存前に同じ理由で止める */
export const API_KEY_MIN_LENGTH = 8;
export const API_KEY_MAX_LENGTH = 2048;

/** provider メモの上限。秘密情報ではなく、長文でカードが伸びるのを抑える境界 */
export const MEMO_MAX_LENGTH = 500;

export const MODEL_SETTINGS_NOTE = "登録したキーは保存され、再起動後も使われます。登録済みのキーは再表示しません。";

/** SDK に loginLabel が無い provider の画面用の名前。badge は名詞、ボタンは動作で出す */
const OAUTH_LOGIN_LABELS: Record<string, { name: string; action: string }> = {
  "openai-codex": { name: "Codex の OAuth", action: "Codex にサインイン" },
};

function oauthName(provider: ProviderAuthSetting): string {
  return provider.oauthLoginLabel ?? OAUTH_LOGIN_LABELS[provider.provider]?.name ?? "OAuth";
}

function oauthAction(provider: ProviderAuthSetting): string {
  return provider.oauthLoginLabel ?? OAUTH_LOGIN_LABELS[provider.provider]?.action ?? "OAuth でサインイン";
}

export type ProviderBadgeTone = "ok" | "muted" | "warn";

export interface ProviderBadge {
  label: string;
  tone: ProviderBadgeTone;
}

/** 認証の出所ラベル。生のラベルや値は出さず、既知の分類だけを日本語にする */
function authSourceLabel(provider: ProviderAuthSetting): string {
  switch (provider.auth.source) {
    case "runtime":
      return "この画面で登録済み（実効）";
    case "environment": {
      const names = provider.auth.environmentVariables;
      return names.length > 0 ? `環境変数（${names.join(", ")}）` : "環境変数";
    }
    case "stored":
      // auth.json の保存値は OAuth と APIキーで意味が違う。種別が不明なら出所だけを出す
      if (provider.credentialKind === "oauth") return `保存済み（auth.json）: ${oauthName(provider)}`;
      return provider.credentialKind === "api_key" ? "保存済み（auth.json）: APIキー" : "保存済み（auth.json）";
    case "models_json_key":
      return "models.json のキー";
    case "models_json_command":
      return "models.json のコマンド";
    case "fallback":
      return "フォールバック";
    default:
      return "認証済み";
  }
}

/**
 * 認証状態のバッジ。未反映 (degraded) とカタログ外を先に見て、保存行の有無だけで「使える」と
 * 見せない。実効の出所は auth.source があればそちらを優先する。
 */
export function providerAuthBadge(provider: ProviderAuthSetting): ProviderBadge {
  if (provider.degraded === "apply") return { label: "保存済み（未反映）", tone: "warn" };
  if (provider.degraded === "remove") return { label: "削除が未反映", tone: "warn" };
  if (provider.orphan) return { label: provider.managed ? "カタログ外（保存済み）" : "カタログ外", tone: "warn" };
  if (provider.auth.configured) return { label: authSourceLabel(provider), tone: "ok" };
  return { label: provider.supportsOAuth ? "未設定（OAuth 可）" : "未設定", tone: "muted" };
}

/**
 * この画面から回復操作 (再同期) を出せるか。UI 外で張られた overlay を消さないため、
 * サーバーはカタログにある provider か degraded が remove の provider だけを受ける。
 */
export function resyncAvailable(provider: ProviderAuthSetting): boolean {
  if (!provider.degraded) return false;
  return !provider.orphan || provider.degraded === "remove";
}

/**
 * degraded の回復案内。そのカードで押せる操作だけを案内する ([再同期] は resyncAvailable() が
 * true のときだけ。カタログ外は resync も 400 になるため削除か復帰へ導く)。
 */
export function degradedNotice(provider: ProviderAuthSetting): string | undefined {
  if (provider.degraded === "apply") {
    return provider.orphan
      ? "保存済みのキーは実行中のランタイムへ反映できません（現在のカタログに無い provider です）。[削除] で保存を取り消すか、カタログに戻ってから登録し直してください。"
      : "保存済みのキーが実行中のランタイムへ反映されていません。[再同期] を実行するか、次回の変更か再起動で反映されます。";
  }
  if (provider.degraded === "remove") {
    return "保存行は削除済みですが、実行中のランタイムに前のキーが残っている可能性があります。[再同期] で削除を再試行できます。";
  }
  return undefined;
}

/**
 * この画面のキーが auth.json の OAuth を覆っているときの案内。auth.json を読めない / 壊れている
 * ときは hiddenStoredOAuth が false へ縮退するので何も出さない (推測で警告しない)。
 */
export function hiddenStoredOAuthNotice(provider: ProviderAuthSetting): string | undefined {
  if (!provider.hiddenStoredOAuth) return undefined;
  const label = oauthName(provider);
  // 削除が未反映の間は DB 行が無く [削除] を出せず、DELETE も 400 になる。押せる [再同期] を案内する
  if (provider.degraded === "remove") {
    return `この画面のキーが優先され、${label} は使われていません。[再同期] でキーの削除を反映してください。`;
  }
  return `この画面のキーが優先され、${label} は使われていません。使うにはキーを削除してください。`;
}

export interface ProviderGroups {
  /** 設定済み (認証済み / 保存済み / 利用可能モデルあり) を元の順で先頭に */
  configured: ProviderAuthSetting[];
  unconfigured: ProviderAuthSetting[];
}

export function availableCountOf(catalog: RuntimeModelsResponse | null, provider: string): number {
  const entry = catalog?.providers.find((candidate) => candidate.provider === provider);
  return entry?.models.filter((model) => model.available).length ?? 0;
}

/**
 * この provider を使っている会話の数と最終使用。最終使用は保存値ではなく、セッション一覧の
 * `model` + `lastUsedAt` から導出する (会話の最終更新であって、取り消し・削除で減り得る)。
 */
export interface ProviderUsage {
  /** この provider のモデルを使っている会話の数 */
  sessions: number;
  /** その中で最も新しい lastUsedAt。1 件も無ければ null */
  lastUsedAt: number | null;
}

/**
 * provider ごとの使用状況。`model` は `provider/model` 形式で、区切りは最初の `/` だけ
 * (model id に `/` を含み得る。server の parseModelRef と同じ規則)。`model` の無い会話は母数から除く。
 */
export function providerUsage(sessions: SessionSummary[], provider: string): ProviderUsage {
  let count = 0;
  let lastUsedAt: number | null = null;
  for (const session of sessions) {
    const model = session.model;
    if (!model) continue;
    const slash = model.indexOf("/");
    // provider が空 / id が空の壊れた値は数えない (parseModelRef と同じ扱い)
    if (slash <= 0 || slash === model.length - 1) continue;
    if (model.slice(0, slash) !== provider) continue;
    count += 1;
    if (lastUsedAt === null || session.lastUsedAt > lastUsedAt) lastUsedAt = session.lastUsedAt;
  }
  return { sessions: count, lastUsedAt };
}

// provider 詳細の入力下書きは両タブの親が持つ

/** provider 詳細の入力下書き。タブ切替・provider 切替・検索を跨いで親が保つ */
export interface ProviderDraft {
  apiKey: string;
  memo: string;
}

/** 下書きがまだ無い provider の初期値。メモは保存値から始める */
export function providerDraftBase(provider: ProviderAuthSetting): ProviderDraft {
  return { apiKey: "", memo: provider.memo ?? "" };
}

/**
 * 入力欄に出す下書き。まだ触っていない provider は保存値 (メモ) から作り、触った後は親の下書きを使う。
 * 子を再マウントしても編集中の値を失わないための入口 (provider.memo で再初期化しない)。
 */
export function providerDraftOf(drafts: Record<string, ProviderDraft>, provider: ProviderAuthSetting): ProviderDraft {
  return drafts[provider.provider] ?? providerDraftBase(provider);
}

/**
 * 下書きをフィールド単位で更新する (`base` は下書きが無いときの初期値)。`patch` に無いフィールドは
 * 最新の値を保ち、保存待ちの入力や外部変化を古いスナップショットで上書きしない (同じ内容なら同じ参照)。
 */
export function withProviderDraft(
  drafts: Record<string, ProviderDraft>,
  provider: string,
  base: ProviderDraft,
  patch: Partial<ProviderDraft>,
): Record<string, ProviderDraft> {
  const current = drafts[provider] ?? base;
  const next = { ...current, ...patch };
  if (current.apiKey === next.apiKey && current.memo === next.memo) return drafts;
  return { ...drafts, [provider]: next };
}

/**
 * この画面でサインインを完了できるか。DTO のフラグが未指定 (旧サーバー) のときは「できない」へ倒す
 * (fail-closed)。判定の正はサーバー側の許可リストで、画面はここでは推測しない。
 */
function canSignInHere(provider: ProviderAuthSetting): boolean {
  return provider.canSignInHere === true;
}

/**
 * 一覧から行ごと落とすか。OAuth はあるがサインインもキー登録もできず、キー保存行も持たない provider
 * だけを落とす。カタログ外 (orphan) は認証を戻す導線を消さないため残す (docs/model-settings.md#oauth-サインイン)。
 */
function hiddenFromProviderList(provider: ProviderAuthSetting): boolean {
  return (
    provider.supportsOAuth &&
    !canSignInHere(provider) &&
    !provider.canSetApiKey &&
    !provider.orphan &&
    !provider.managed
  );
}

/**
 * 設定済みを先頭に、未設定は畳めるよう後ろへ分ける。並びはサーバーが返した順を保つ。
 * カスタムプロバイダーは専用セクションが持つため、通常の一覧には入れない（件数にも含めない）。
 */
export function groupProviders(
  settings: ModelsSettingsResponse,
  catalog: RuntimeModelsResponse | null,
): ProviderGroups {
  const groups: ProviderGroups = { configured: [], unconfigured: [] };
  for (const provider of settings.providers) {
    if (provider.custom === true) continue;
    if (hiddenFromProviderList(provider)) continue;
    // メモは SDK に触れないため「認証済み」ではないが、折りたたみの中に隠れると見つけられない
    const settled =
      provider.auth.configured ||
      provider.managed ||
      provider.memo !== null ||
      availableCountOf(catalog, provider.provider) > 0;
    (settled ? groups.configured : groups.unconfigured).push(provider);
  }
  return groups;
}

export function validateApiKey(value: string): string | undefined {
  if (value.length < API_KEY_MIN_LENGTH) return `APIキーは ${API_KEY_MIN_LENGTH} 文字以上で入力してください。`;
  if (value.length > API_KEY_MAX_LENGTH) return `APIキーは ${API_KEY_MAX_LENGTH} 文字以内で入力してください。`;
  return undefined;
}

/** メモは上限だけを見る。空文字はクリア（行を消して未設定へ戻す）として許す */
export function validateMemo(value: string): string | undefined {
  if (value.length > MEMO_MAX_LENGTH) return `メモは ${MEMO_MAX_LENGTH} 文字以内で入力してください。`;
  return undefined;
}

export type MutationAction = "save" | "delete" | "resync" | "availability" | "memo";

// OAuth サインイン (Sign in with ChatGPT など)

/** 進行中はこの間隔で `GET /api/settings/models` を読み直す (ブラウザの承認はサーバー側で進む) */
export const OAUTH_LOGIN_POLL_MS = 2_000;

export const OAUTH_LOGIN_STARTED_NOTE = "サインインを開始しました。ブラウザで認可ページを開いて承認してください。";
export const OAUTH_LOGIN_CODE_NOTE = "貼り付けた URL を送信しました。完了まで待っています。";
export const OAUTH_LOGIN_CANCEL_NOTE = "サインインを中断しました。";
export const OAUTH_LOGIN_SELECT_NOTE = "サインイン方法を選択しました。表示に従って承認してください。";
export const OAUTH_LOGIN_SELECT_CONTINUE_TEXT = "この方式で続ける";
export const OAUTH_LOGIN_DONE_NOTE = "サインインしました。利用可能なモデルを更新しています。";
export const OAUTH_LOGIN_SIGNOUT_NOTE = "サインアウトしました。認証情報は Pi の auth.json から削除されました。";

/**
 * サインイン操作の直後の注記。進行中のときだけ操作の文言を出し、終端 (完了・失敗) は詳細ペインの
 * 表示に任せて既定の注記へ戻す (「開始しました」が失敗の表示と食い違わないようにする)。
 */
export function oauthLoginNote(state: OAuthLoginState | null, running: string): { text: string; error: boolean } {
  return state?.status === "running" ? { text: running, error: false } : { text: MODEL_SETTINGS_NOTE, error: false };
}

/** 応答から 1 provider のサインイン状態を取る。行が無い / 未開始は null */
export function providerLoginState(response: ModelsSettingsResponse, provider: string): OAuthLoginState | null {
  return response.providers.find((entry) => entry.provider === provider)?.login ?? null;
}

/**
 * 認証が変わった後に health とカタログを取り直す。適用の可否 (`createRequestGate()` の判定) は
 * 呼び出し側が 1 つだけ作って両方へ渡す (途中で世代を始めると、成功した応答も捨てて候補が古いまま残る)。
 */
export async function refreshModelsForAuthChange(input: {
  canApply: () => boolean;
  refreshHealth: (isCurrent?: () => boolean) => Promise<Health | null>;
  loadCatalog: (canApply: () => boolean) => Promise<void>;
}): Promise<void> {
  await input.refreshHealth(input.canApply);
  await input.loadCatalog(input.canApply);
}

/**
 * この画面でサインインを完了できない provider の理由。サインインの操作とサインイン手順の説明の代わりに
 * 出す。手順が「同一マシンのブラウザ」を前提にしているため、この provider のカードへは混ぜない。
 */
export const OAUTH_UNSUPPORTED_NOTICE =
  "このプロバイダーは、この画面のサインイン対象に含まれていません。同じ agent dir を使う pi /login でサインインしてください（手順は docs/model-settings.md の OAuth サインイン）。";

// OAuth サインインの文言 (常時表示の説明はこの module の純関数が持つ)

/** 未認証の説明。サインインの操作の前に、何が起きるかを先に伝える */
export const OAUTH_IDLE_NOTICE = "ブラウザのタブで承認すると、この画面の表示が自動で更新されます。";
/** 進行中の主文。認可 URL がまだ届いていない間の 1 行 (届いた後はサーバーの定数を使う) */
export const OAUTH_PREPARING_NOTICE = "認可の準備をしています。";
/** 空タブを遷移できたときの補足。動詞句の action を前置きすると「〜にサインインの承認ページ」と壊れる */
export const OAUTH_POPUP_OPENED_NOTICE = "承認ページを開きました。";
/** 空タブを遷移できなかったときに出すフォールバックのリンク。補足とは排他 */
export const OAUTH_FALLBACK_LINK_TEXT = "承認ページを開く";
/** 折りたたみ (別のマシンのブラウザ) の summary と説明・注意 */
export const OAUTH_MANUAL_SUMMARY = "別のマシンのブラウザで承認する場合";
export const OAUTH_MANUAL_DESCRIPTION =
  "この URL を別のマシンのブラウザで開いて承認し、表示された URL（またはコード）を貼り付けます。";
export const OAUTH_MANUAL_PORT_NOTE =
  "同じホストで別のサインインを同時に進めると、ポートの競合で失敗することがあります。";
/** 折りたたみの中のコピー操作 ([URL をコピー] は認可 URL があるときだけ有効) */
export const OAUTH_COPY_URL_TEXT = "URL をコピー";
export const OAUTH_COPY_CODE_TEXT = "コードをコピー";
export const OAUTH_COPY_DONE_TEXT = "コピーしました";
/** 折りたたみは出ているが貼り付けを受け付けていないときの 1 行 (サーバーも 400 を返す) */
export const OAUTH_PASTE_UNAVAILABLE_NOTICE = "いまは貼り付けを受け付けていません。";
/** 常時表示の注意。期限と利用条件を折りたたみの外へ出し、押す前に読めるようにする */
export const OAUTH_NOTES: readonly string[] = [
  "サインインは開始から 10 分で自動的に中断します。",
  "この画面のサインインはローカルの単一ユーザー向けです。公開・リモート提供・複数人での利用は対象外です。",
];
/** サインイン済みの provider で再サインインを案内する 1 行 */
export const OAUTH_SIGNED_IN_NOTE = "すでにサインイン済みです（再サインインできます）。";

/**
 * サインインのセクションの状態。主状態を先に、進行中の中は副状態に分ける。デバイスコードは `authUrl` も
 * 持つため、この順 (デバイスコード → 承認待ち → URL 未着) でなければ承認待ちに食われる。
 */
export type OAuthPanelState =
  | "unconfigured"
  | "signed-in"
  | "awaiting-method"
  | "awaiting-url"
  | "awaiting-authorization"
  | "awaiting-code"
  | "device-code"
  | "succeeded"
  | "cancelled"
  | "failed";

/** `oauthPanelView()` の入力のうち、DTO から導けないもの */
export interface OAuthPanelOptions {
  /** 開始クリックで開いた空タブを認可 URL へ遷移できたか。リンクと補足の出し分けに使う */
  popupNavigated?: boolean;
}

/** provider 詳細の OAuth セクションの見た目。DOM に依存させず、条件だけをここで決める */
export interface OAuthPanelView {
  /** セクションを出すか。OAuth を持たない provider とカタログ外 (SDK が受けない) では出さない */
  visible: boolean;
  /** サインインの操作 (開始 / 進行表示 / 貼り付け / [中断]) を出すか */
  canSignIn: boolean;
  /** サインインの操作を出せない理由。canSignIn のときは undefined */
  unsupportedNotice?: string;
  /** [Sign in with ChatGPT] などのボタン名。provider の `oauth.loginLabel` が無ければ汎用の文言 */
  loginLabel: string;
  /** 進行中 / 直近の結果。null = 未開始 */
  login: OAuthLoginState | null;
  /** 進行中の方式選択 (SDK の select)。null = 選択待ちではない */
  select: OAuthLoginSelect | null;
  /** [サインアウト] を出すか。auth.json の OAuth が実効のときと、この画面のキーが覆っているとき */
  signOut: boolean;
  /** すでにサインイン済みか。再サインインの注記に使う */
  signedIn: boolean;
  /** 主状態 + 進行中の副状態 */
  state: OAuthPanelState;
  /** 進行中か ([中断] を出す条件) */
  running: boolean;
  /** 未認証の説明。サインインの操作の前に出す (それ以外は null) */
  notice: string | null;
  /** 進行中の主文。サーバーの `instructions` が無い間は準備中の 1 行 */
  instructions: string | null;
  /** 進行中の補助行。主文と併記し、置き換えない */
  progress: string | null;
  /** デバイスコード方式のコード。null = この方式ではない */
  userCode: string | null;
  /** 進行中に開く認可 URL。それ以外は null */
  authUrl: string | null;
  /** [URL をコピー] を有効にするか */
  canCopyUrl: boolean;
  /** 折りたたみ (別のマシンのブラウザ) を出すか。承認待ちのときだけ */
  showManual: boolean;
  /** 折りたたみの中の貼り付けフォームを出すか (`input` があるときだけ) */
  showPasteForm: boolean;
  /** 折りたたみの中に「貼り付けを受け付けていない」を出すか (送信後を含む) */
  showPasteUnavailable: boolean;
  /** 空タブを遷移できたときの補足を出すか。フォールバックのリンクとは排他 */
  showPopupNotice: boolean;
  /**
   * 遷移できなかったときのフォールバックのリンクを出すか。折りたたみの有無とは独立に決める
   * (デバイスコード方式は折りたたみを出さないため、パネルにリンクが要る)
   */
  showFallbackLink: boolean;
}

/**
 * OAuth セクションの表示条件。overlay が実効のときも `hiddenStoredOAuth` で auth.json の OAuth を見て
 * サインアウトを出す。読取失敗は不明なので実効の種別だけで決め、未指定の操作は出さない (fail-closed)。
 */
export function oauthPanelView(provider: ProviderAuthSetting, options: OAuthPanelOptions = {}): OAuthPanelView {
  const canSignIn = canSignInHere(provider);
  const login = provider.login ?? null;
  const running = login?.status === "running";
  const signedIn = provider.credentialKind === "oauth";
  // 認可 URL とコードは進行中の値。終端や再同期の途中では落とす (サーバーも進行中だけを載せる)
  const authUrl = running ? (login?.authUrl ?? null) : null;
  const userCode = running ? (login?.userCode ?? null) : null;
  const select = running ? (login?.select ?? null) : null;
  const showManual = running && authUrl !== null && userCode === null;
  // 貼り付けフォームは `input` があるときだけ。送信後 (null へ戻る) は受け付けていないことを出す
  const pasteOpen = login !== null && login.input !== null;
  const state: OAuthPanelState =
    login === null
      ? signedIn
        ? "signed-in"
        : "unconfigured"
      : login.status !== "running"
        ? login.status
        : select !== null
          ? "awaiting-method"
          : userCode !== null
            ? "device-code"
            : authUrl === null
              ? "awaiting-url"
              : login.input !== null
                ? "awaiting-code"
                : "awaiting-authorization";
  return {
    visible: provider.supportsOAuth && !provider.orphan,
    canSignIn,
    ...(canSignIn ? {} : { unsupportedNotice: OAUTH_UNSUPPORTED_NOTICE }),
    loginLabel: oauthAction(provider),
    login,
    select,
    signOut: provider.hiddenStoredOAuth || provider.credentialKind === "oauth",
    signedIn,
    state,
    running,
    notice: state === "unconfigured" ? OAUTH_IDLE_NOTICE : null,
    instructions: running && select === null ? (login?.instructions ?? OAUTH_PREPARING_NOTICE) : null,
    progress: running ? (login?.progress ?? null) : null,
    userCode,
    authUrl,
    canCopyUrl: authUrl !== null,
    showManual,
    showPasteForm: showManual && pasteOpen,
    showPasteUnavailable: showManual && !pasteOpen,
    showPopupNotice: running && authUrl !== null && options.popupNavigated === true,
    showFallbackLink: running && authUrl !== null && options.popupNavigated !== true,
  };
}

/**
 * プロバイダー詳細の認証方法のタブ。2 経路を 1 行の中で分け、既定は実効側にする。
 * 「使用中」は実効が OAuth かこの画面のキーのときだけ付ける (認証バッジが種別を示す)。
 */
export type CredentialTab = "api_key" | "sign_in";

export interface CredentialTabsView {
  /** タブを出すか。2 経路とも使える provider だけ (カタログ外は OAuth の操作が無いため出さない) */
  visible: boolean;
  /** provider を開いたときに選ぶタブ */
  initial: CredentialTab;
  /** 実効が OAuth。「サインイン」に「使用中」を付ける */
  oauthInUse: boolean;
  /** 実効がこの画面のキー。「APIキー」に「使用中」を付ける */
  apiKeyInUse: boolean;
  /** 「サインイン」に出す状態の印。null = 印なし (成功・中断・未開始では出さない) */
  signInMark: "running" | "failed" | null;
  /** 「サインイン」タブの読み上げラベル。印と同じ状態を含める */
  signInAriaLabel: string;
  /** 「APIキー」タブの読み上げラベル */
  apiKeyAriaLabel: string;
}

export function providerCredentialTabs(provider: ProviderAuthSetting): CredentialTabsView {
  const status = provider.login?.status ?? null;
  const oauthInUse = provider.credentialKind === "oauth";
  return {
    visible: provider.canSetApiKey && provider.supportsOAuth && !provider.orphan,
    initial:
      provider.credentialKind === "oauth"
        ? "sign_in"
        : provider.credentialKind === "api_key"
          ? "api_key"
          : canSignInHere(provider)
            ? "sign_in"
            : "api_key",
    oauthInUse,
    apiKeyInUse: provider.credentialKind === "api_key" && provider.auth.source === "runtime",
    signInMark: status === "running" ? "running" : status === "failed" ? "failed" : null,
    signInAriaLabel:
      status === "running"
        ? "サインイン（進行中）"
        : status === "failed"
          ? "サインイン（失敗）"
          : oauthInUse
            ? "サインイン（使用中）"
            : "サインイン",
    apiKeyAriaLabel:
      provider.credentialKind === "api_key" && provider.auth.source === "runtime" ? "APIキー（使用中）" : "APIキー",
  };
}

/** 削除の確認。既存の会話は自動でモデルを切り替えないため、影響を先に伝える */
export function deleteConfirmRequest(name: string): ConfirmRequest {
  return {
    kind: "confirm",
    title: "APIキーを削除",
    subject: { label: "削除する provider", value: name },
    body: [
      "以降の送信が認証で失敗することがあり、未ロードの会話は復元時に別のモデルへ切り替わります。",
      "環境変数や auth.json の認証があれば、そちらが使われます。",
    ],
    confirmLabel: "削除する",
    danger: true,
  };
}

/** 変更系の応答 (200) を操作の種類に応じた注記へ写す。applied_unsynced は再同期を案内する */
export function mutationNote(
  action: MutationAction,
  response: ModelMutationResponse,
  /** memo だけ: 空にして保存した (行を消した) かどうかで文言を分ける */
  memoCleared = false,
): { text: string; error: boolean } {
  const unsynced = response.state === "applied_unsynced";
  const suffix =
    "保存しましたが、実行中のランタイムへは未反映です。再同期を実行するか、次回の変更か再起動で反映されます。";
  switch (action) {
    case "save":
      return unsynced
        ? { text: `APIキーを${suffix}`, error: true }
        : { text: "APIキーを保存しました。モデル候補を更新しています。", error: false };
    case "delete":
      return unsynced
        ? { text: `削除は${suffix}`, error: true }
        : { text: "この画面で登録したAPIキーを削除しました。", error: false };
    case "resync":
      return unsynced
        ? { text: "再同期できませんでした。時間をおいてもう一度実行してください。", error: true }
        : { text: "再同期しました。モデル候補を更新しています。", error: false };
    case "availability":
      // SDK 呼び出しを含まないため applied_unsynced にはならない
      return { text: "利用可能なモデルを保存しました。新しい会話の候補を更新しています。", error: false };
    case "memo":
      // SDK に触れないため applied_unsynced にはならない
      return { text: memoCleared ? "メモを消しました。" : "メモを保存しました。", error: false };
  }
}

// カタログの手動更新 (POST /api/settings/models/catalog/refresh)

/** サーバーが取得失敗を `catalogError` に載せなかったときの完了文言 */
export const MODEL_CATALOG_REFRESH_NOTE = "カタログを更新しました。";
/** 応答自体が得られなかったときの前置き。応答が得られた失敗はサーバーの文言をそのまま出す */
export const MODEL_CATALOG_REFRESH_FAILURE_PREFIX = "モデル一覧を取得できませんでした。";

/** [カタログ更新] の反映内容。applied が false のときは一覧も catalogError も変えず、注記だけを差し替える */
export type ModelCatalogRefreshApply =
  | { applied: true; catalog: RuntimeModelsResponse; note: { text: string; error: boolean } }
  | { applied: false; note: { text: string; error: boolean } };

/**
 * [カタログ更新] の 1 行注記。サーバーが完結した 1 文を返す契約なので、クライアントは固定 suffix を足さない
 * (部分成功と PI_OFFLINE で「一覧が変わる / 変わらない」が異なり、一律の suffix では正しく書けない)。
 */
export function modelCatalogRefreshNote(catalogError: string | null): string {
  return catalogError ?? MODEL_CATALOG_REFRESH_NOTE;
}

/**
 * カタログ更新の API 呼び出しと、応答から一覧・注記への反映内容の決定。HTTP の失敗 (503 を含む) は
 * 例外にせず `applied: false` へ寄せ、呼び出し側は手元の一覧を差し替えずに注記だけを出す。
 */
export async function runModelCatalogRefresh(
  fetchCatalog: () => Promise<ModelCatalogRefreshResponse>,
): Promise<ModelCatalogRefreshApply> {
  try {
    const { catalogError, ...catalog } = await fetchCatalog();
    return {
      applied: true,
      catalog,
      note: { text: modelCatalogRefreshNote(catalogError), error: catalogError !== null },
    };
  } catch (error) {
    const message = messageFor(error);
    return { applied: false, note: { text: `${MODEL_CATALOG_REFRESH_FAILURE_PREFIX}${message}`, error: true } };
  }
}

// モデル候補 (選択リスト) とアプリ既定モデルの編集

/** カタログのモデル参照を "provider/model" にする（API の allowedModels と同じ表記） */
export function modelRefKey(ref: ModelRef): string {
  return `${ref.provider}/${ref.id}`;
}

/**
 * "provider/model" から provider を取り出す。区切りは最初の `/` だけ
 * (model id に `/` を含み得る。server の parseModelRef と同じ規則)。
 */
export function modelKeyProvider(key: string): string {
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(0, slash) : key;
}

export function modelKeyId(key: string): string {
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(slash + 1) : key;
}

/** カタログの provider を落とさず 1 件ずつ扱うための平坦化 */
export interface CatalogModelEntry {
  key: string;
  name: string;
  available: boolean;
  /** モデルの能力。旧 BFF の応答には無い (undefined = 不明として扱う) */
  supportsThinking?: boolean;
  thinkingLevels?: ThinkingLevel[];
}

export function catalogModelEntries(catalog: RuntimeModelsResponse | null): CatalogModelEntry[] {
  return (catalog?.providers ?? []).flatMap((provider) =>
    provider.models.map((model) => ({
      key: modelRefKey({ provider: provider.provider, id: model.id }),
      name: model.name,
      available: model.available,
      ...(model.supportsThinking === undefined ? {} : { supportsThinking: model.supportsThinking }),
      ...(model.thinkingLevels === undefined ? {} : { thinkingLevels: model.thinkingLevels }),
    })),
  );
}

/**
 * モデル候補の下書き。`allowed` は "provider/model" の明示リストで、空配列は UI から送らない
 * (API は空配列を制限なしへ正規化するため、画面側で 0 件の保存を止める)。
 */
export interface AvailabilityDraft {
  /** 選択したモデル。表示は API の allowedModels と同じ表記 */
  allowed: string[];
  /** 保存値としての既定モデル（`provider/id`）。未設定は null */
  defaultModel: string | null;
  /** 保存値としての既定 Effort。未設定は null (PI_THINKING → medium へ落ちる) */
  defaultThinkingLevel: ThinkingLevel | null;
}

/**
 * 候補に出さないエントリを下書きから落とす。表示と同じ「認証済み provider か」で判定し、
 * カタログ外は保存が 400 になるため残して警告から外せるようにする (カタログ無しでは判定しない)。
 */
export function pruneAvailabilityDraft(
  draft: AvailabilityDraft,
  catalog: RuntimeModelsResponse | null,
): AvailabilityDraft {
  if (catalog === null) return draft;
  const authenticated = new Set(
    catalog.providers.filter((provider) => provider.auth.configured).map((provider) => provider.provider),
  );
  const outsideCatalog = new Set(allowedModelsOutsideCatalog(draft.allowed, catalog));
  const allowed = draft.allowed.filter((key) => authenticated.has(modelKeyProvider(key)) || outsideCatalog.has(key));
  // 既定が選択外になると保存が 400 になるため、落とした選択を指す既定は未設定へ戻す
  const defaultModel = draft.defaultModel !== null && !allowed.includes(draft.defaultModel) ? null : draft.defaultModel;
  // 既定モデルが無ければ既定 Effort の相手が居ないため、下書きでも未設定へ揃える (画面に出ない値を保存しない)
  const defaultThinkingLevel = defaultModel === null ? null : draft.defaultThinkingLevel;
  if (
    allowed.length === draft.allowed.length &&
    defaultModel === draft.defaultModel &&
    defaultThinkingLevel === draft.defaultThinkingLevel
  ) {
    return draft;
  }
  return { allowed, defaultModel, defaultThinkingLevel };
}

/**
 * 下書きの初期値。`allowedModels === null` は全モデル選択として明示リストへ展開し、保存済みの
 * 既定モデルが集合に無ければ 1 件足して、認証の無い provider の選択を落とす。
 */
export function availabilityDraftFromSettings(
  settings: Pick<ModelsSettingsResponse, "allowedModels" | "defaultModel" | "defaultThinkingLevel">,
  catalog: RuntimeModelsResponse | null,
): AvailabilityDraft {
  const allowed =
    settings.allowedModels === null
      ? catalogModelEntries(catalog)
          .filter((entry) => entry.available)
          .map((entry) => entry.key)
      : [...settings.allowedModels];
  if (settings.defaultModel && !allowed.includes(settings.defaultModel)) allowed.push(settings.defaultModel);
  return pruneAvailabilityDraft(
    {
      allowed,
      defaultModel: settings.defaultModel,
      defaultThinkingLevel: settings.defaultThinkingLevel,
    },
    catalog,
  );
}

/**
 * 下書きの比較基準。`settings` はこの基準を作った保存値、`builtWithCatalog` はカタログつきで
 * 初期値を作ったか (null の展開と、認証の無い provider の除去にカタログが要る)。
 */
export interface AvailabilityDraftState {
  settings: Pick<ModelsSettingsResponse, "allowedModels" | "defaultModel" | "defaultThinkingLevel">;
  initial: AvailabilityDraft;
  builtWithCatalog: boolean;
}

/**
 * 保存値とカタログから下書きの比較基準を作る。作り直すのは保存値が変わったときと、カタログ無しで
 * 作った初期値をまだ作り直していないときだけで、それ以外は同じ参照を返す (編集中の下書きを置換しない)。
 */
export function availabilityDraftState(
  previous: AvailabilityDraftState | null,
  settings: Pick<ModelsSettingsResponse, "allowedModels" | "defaultModel" | "defaultThinkingLevel">,
  catalog: RuntimeModelsResponse | null,
): AvailabilityDraftState {
  // カタログが無い間は保存値のまま作り、初回の到着で 1 回だけ作り直す (初回の再取得では作り直さない)
  const needsCatalogBuild = catalog !== null && !(previous?.builtWithCatalog ?? false);
  if (previous && !needsCatalogBuild && sameAvailabilitySettings(previous.settings, settings)) return previous;
  return {
    settings,
    initial: availabilityDraftFromSettings(settings, catalog),
    builtWithCatalog: catalog !== null || (previous?.builtWithCatalog ?? false),
  };
}

/** 設定 API の配列参照が変わっても、保存値の要素内容が同じなら編集中の下書きを保つ */
export function sameAvailabilitySettings(
  left: Pick<ModelsSettingsResponse, "allowedModels" | "defaultModel" | "defaultThinkingLevel">,
  right: Pick<ModelsSettingsResponse, "allowedModels" | "defaultModel" | "defaultThinkingLevel">,
): boolean {
  if (left.defaultModel !== right.defaultModel) return false;
  if (left.defaultThinkingLevel !== right.defaultThinkingLevel) return false;
  if (left.allowedModels === null || right.allowedModels === null) return left.allowedModels === right.allowedModels;
  return (
    left.allowedModels.length === right.allowedModels.length &&
    left.allowedModels.every((model, index) => model === right.allowedModels?.[index])
  );
}

/** 下書きと保存値の差分。選択は集合として扱い、並び順だけの違いは差分にしない */
export function availabilityDraftIsDirty(draft: AvailabilityDraft, initial: AvailabilityDraft): boolean {
  if (draft.defaultModel !== initial.defaultModel) return true;
  if (draft.defaultThinkingLevel !== initial.defaultThinkingLevel) return true;
  const draftAllowed = new Set(draft.allowed);
  const initialAllowed = new Set(initial.allowed);
  return draftAllowed.size !== initialAllowed.size || [...draftAllowed].some((model) => !initialAllowed.has(model));
}

/**
 * provider 単位の一括操作。[すべて解除] はカタログに無い provider でも保存済みエントリを外せる
 * ように、カタログではなく下書きから対象を引く。
 */
export function setAvailabilityProviderModels(
  draft: AvailabilityDraft,
  providerId: string,
  selected: boolean,
  catalog: RuntimeModelsResponse | null,
): AvailabilityDraft {
  const provider = catalog?.providers.find((entry) => entry.provider === providerId);
  const providerKeys = selected
    ? (provider?.models ?? []).map((model) => modelRefKey({ provider: providerId, id: model.id }))
    : draft.allowed.filter((key) => modelKeyProvider(key) === providerId);
  if (providerKeys.length === 0) return draft;

  const selectedKeys = new Set(providerKeys);
  const allowed = selected
    ? [...new Set([...draft.allowed, ...providerKeys])]
    : draft.allowed.filter((key) => !selectedKeys.has(key));
  const defaultModel =
    !selected && draft.defaultModel && modelKeyProvider(draft.defaultModel) === providerId ? null : draft.defaultModel;
  const defaultThinkingLevel = defaultModel === null ? null : draft.defaultThinkingLevel;
  return { ...draft, allowed, defaultModel, defaultThinkingLevel };
}

/** 保存形へ正規化する。空配列は「制限なし」へ寄せる（サーバーと同じ扱い） */
export function normalizeAllowedModels(allowed: string[]): string[] | null {
  return allowed.length > 0 ? allowed : null;
}

/** 保存値・下書きにあるが、現在のカタログに無いエントリ。保存すると 400 になるため画面で消す */
export function allowedModelsOutsideCatalog(allowed: string[], catalog: RuntimeModelsResponse | null): string[] {
  const keys = new Set(catalogModelEntries(catalog).map((entry) => entry.key));
  return allowed.filter((key) => !keys.has(key));
}

export interface AvailabilityCounts {
  /** 表示集合（認証済み provider のカタログ + 選択済みエントリ）のうち利用可能なモデル数 */
  available: number;
  /** 選択中のモデル数 */
  selected: number;
}

/** 候補の集計。状態表示は絞り込み前の groups から数える */
export function availabilityCounts(groups: CandidateGroup[]): AvailabilityCounts {
  let available = 0;
  let selected = 0;
  for (const group of groups) {
    for (const row of group.rows) {
      if (row.available) available += 1;
      if (row.checked) selected += 1;
    }
  }
  return { available, selected };
}

export interface AvailabilityNotice {
  /** 常時出す警告（既定に選んだモデルが未認証のとき） */
  warning?: string;
  /** [保存] を押したときの確認。確認が不要なら undefined */
  confirm?: string;
}

/**
 * 保存前の警告と確認文。選択 0 件はコンポーネントが保存を止めるため扱わず、ここは DOM に依存せず
 * 文言だけを組み立てる (確認の出し方は availabilitySaveOnSubmit())。
 */
export function availabilityNotice(
  draft: AvailabilityDraft,
  catalog: RuntimeModelsResponse | null,
): AvailabilityNotice {
  if (!catalog) return {};
  const entries = catalogModelEntries(catalog);
  const selected = new Set(draft.allowed);
  const availableSelected = entries.filter((entry) => selected.has(entry.key) && entry.available).length;
  const defaultEntry = draft.defaultModel ? entries.find((entry) => entry.key === draft.defaultModel) : undefined;
  // ここでの未認証は「カタログにはあるが available でない」を指す（認証状態の詳細はサーバーが持つ）
  const defaultUnavailable = Boolean(draft.defaultModel && defaultEntry && !defaultEntry.available);

  const reasons: string[] = [];
  if (selected.size > 0 && availableSelected === 0) {
    reasons.push("この保存で利用可能なモデルが 0 件になり、新しい会話を作成できなくなります");
  }
  if (defaultUnavailable) reasons.push("既定に選んだモデルは現在利用できません（キー未設定または未認証です）");

  return {
    ...(defaultUnavailable
      ? {
          warning:
            "既定に選んだモデルは現在利用できません。キー未設定または未認証のまま保存すると、新しい会話の作成が 503 で失敗します。",
        }
      : {}),
    ...(reasons.length > 0 ? { confirm: `${reasons.join("。")}。保存しますか？` } : {}),
  };
}

/**
 * 利用可能なモデルの保存操作の状態。確認が要るときは 1 回目の押下で画面内確認を出し、同意後の
 * [保存する] で送る（ネイティブの `window.confirm` は使わない。判定を DOM なしで検証できるようにする）。
 */
export interface AvailabilitySaveState {
  confirming: boolean;
}

export const AVAILABILITY_SAVE_INITIAL: AvailabilitySaveState = { confirming: false };

/** [保存] を押したときの次の一手。send が false なら画面内確認を出すだけにして、PUT を送らない */
export function availabilitySaveOnSubmit(
  state: AvailabilitySaveState,
  notice: AvailabilityNotice,
): { state: AvailabilitySaveState; send: boolean } {
  if (notice.confirm && !state.confirming) return { state: { confirming: true }, send: false };
  return { state: AVAILABILITY_SAVE_INITIAL, send: true };
}

/** 画面内確認に出す文言（確認を出していないときは undefined） */
export function availabilitySaveConfirmMessage(
  state: AvailabilitySaveState,
  notice: AvailabilityNotice,
): string | undefined {
  return state.confirming ? notice.confirm : undefined;
}

/** モデル候補の 1 行。checkbox / モデル名 / ID / 利用可能 の 4 列の材料 */
export interface CandidateRow {
  key: string;
  id: string;
  /** カタログの表示名。カタログ外のエントリは key をそのまま出す */
  name: string;
  available: boolean;
  checked: boolean;
  /** 現在のカタログに無い保存済みエントリ */
  outsideCatalog: boolean;
}

/** モデル候補の provider ごとの折りたたみ 1 件 */
export interface CandidateGroup {
  provider: string;
  /** 表示名。設定 API の provider 行が無ければ provider id */
  name: string;
  badge: ProviderBadge;
  /** 認証済み provider。false の group は保存済みの選択だけを警告付きで出す */
  authenticated: boolean;
  /** 保存済みの選択を残したままにしている理由（未認証・カタログ外） */
  warning?: string;
  /** カタログ全件のうち利用可能な数（catalogCount と合わせて a/b の表記に使う） */
  availableCount: number;
  catalogCount: number;
  /** 下書き全体の選択数（表示行ではなく下書きから数える） */
  selectedCount: number;
  rows: CandidateRow[];
}

/**
 * モデル候補の表示集合。認証済み provider の全件とカタログ外の残存の和集合で、並びはカタログ順
 * (残存は下書きの順で後ろ)。認証の無い provider は下書きに残っていても出さない。
 */
export function candidateGroups(
  draft: AvailabilityDraft,
  catalog: RuntimeModelsResponse | null,
  settings: ModelsSettingsResponse,
): CandidateGroup[] {
  const allowed = new Set(draft.allowed);
  const outsideCatalog = new Set(allowedModelsOutsideCatalog(draft.allowed, catalog));
  const selectedCounts = new Map<string, number>();
  for (const key of allowed) {
    const provider = modelKeyProvider(key);
    selectedCounts.set(provider, (selectedCounts.get(provider) ?? 0) + 1);
  }
  const catalogProviders = new Map((catalog?.providers ?? []).map((entry) => [entry.provider, entry]));
  const settingsProviders = new Map(settings.providers.map((entry) => [entry.provider, entry]));

  // 表示する provider はカタログ順の認証済み → 下書きにしか無い provider（下書きの順）
  const order: string[] = [];
  const known = new Set<string>();
  for (const provider of catalog?.providers ?? []) {
    if (!provider.auth.configured || known.has(provider.provider)) continue;
    known.add(provider.provider);
    order.push(provider.provider);
  }
  for (const key of draft.allowed) {
    const provider = modelKeyProvider(key);
    if (known.has(provider)) continue;
    known.add(provider);
    order.push(provider);
  }

  const groups = order.map((provider): CandidateGroup => {
    const catalogProvider = catalogProviders.get(provider);
    const setting = settingsProviders.get(provider);
    const authenticated = catalogProvider?.auth.configured === true;
    const rows: CandidateRow[] = [];
    const seen = new Set<string>();
    if (authenticated) {
      for (const model of catalogProvider?.models ?? []) {
        const key = modelRefKey({ provider, id: model.id });
        seen.add(key);
        rows.push({
          key,
          id: modelKeyId(key),
          name: model.name,
          available: model.available,
          checked: allowed.has(key),
          outsideCatalog: false,
        });
      }
    }
    // カタログ行として出ていないエントリ。認証済み provider は選択済み全部、未認証 provider は
    // カタログ外の残存だけを出す（認証の無い provider の選択は `pruneAvailabilityDraft()` が落とす）
    for (const key of draft.allowed) {
      if (modelKeyProvider(key) !== provider || seen.has(key)) continue;
      if (!authenticated && !outsideCatalog.has(key)) continue;
      const model = catalogProvider?.models.find((entry) => modelRefKey({ provider, id: entry.id }) === key);
      rows.push({
        key,
        id: modelKeyId(key),
        name: model?.name ?? key,
        available: model?.available ?? false,
        checked: true,
        outsideCatalog: outsideCatalog.has(key),
      });
    }
    const catalogModels = catalogProvider?.models ?? [];
    return {
      provider,
      name: setting?.name ?? provider,
      badge: setting ? providerAuthBadge(setting) : { label: catalogProvider ? "未認証" : "カタログ外", tone: "warn" },
      authenticated,
      ...(authenticated
        ? rows.some((row) => row.outsideCatalog)
          ? { warning: "現在のカタログに無いモデルが保存されています。外すまで保存できません。" }
          : {}
        : catalogProvider
          ? {
              warning:
                "認証が設定されていない provider です。カタログに無い保存済みの選択だけを表示しています。外すまで保存できません。",
            }
          : { warning: "現在のカタログに無い provider です。保存済みの選択を外すことで削除できます。" }),
      availableCount: catalogModels.filter((model) => model.available).length,
      catalogCount: catalogModels.length,
      selectedCount: selectedCounts.get(provider) ?? 0,
      rows,
    };
  });

  return groups.filter((group) => group.authenticated || group.rows.length > 0);
}

/**
 * 検索と「選択済みのみ」で候補を絞る。検索は DOM ではなくカタログのデータ（provider / モデル名 /
 * ID）に当て、当たった provider だけを残す（コンポーネントは検索中にそれを自動展開する）。
 */
export function filterCandidateGroups(
  groups: CandidateGroup[],
  query: string,
  selectedOnly: boolean,
): CandidateGroup[] {
  const needle = query.trim().toLowerCase();
  const matched = (text: string) => text.toLowerCase().includes(needle);
  return groups
    .map((group) => {
      const providerMatched = needle !== "" && (matched(group.provider) || matched(group.name));
      const rows = group.rows.filter((row) => {
        if (selectedOnly && !row.checked) return false;
        return needle === "" || providerMatched || matched(row.name) || matched(row.key);
      });
      return { ...group, rows };
    })
    .filter((group) => group.rows.length > 0);
}

export interface AvailabilityChoice {
  key: string;
  name: string;
  available: boolean;
  inCatalog: boolean;
}

/** 既定モデルの候補。選択済みモデルだけを並べ、カタログ外の保存値も外すまで残す */
export function availabilityDefaultChoices(
  draft: AvailabilityDraft,
  catalog: RuntimeModelsResponse | null,
): AvailabilityChoice[] {
  const entries = catalogModelEntries(catalog);
  const seen = new Set<string>();
  const choices: AvailabilityChoice[] = [];
  for (const key of draft.allowed) {
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = entries.find((candidate) => candidate.key === key);
    choices.push({
      key,
      name: entry?.name ?? key,
      available: entry?.available ?? false,
      inCatalog: entry !== undefined,
    });
  }
  return choices;
}

/** 既定モデルのピッカーの先頭に残す「未設定」の表示 */
export const UNSET_DEFAULT_MODEL_LABEL = "未設定";

/** 既定モデルの保存が無いときの案内。設定 → モデル と入力欄の上のモデル名の両方の入口を示す */
export const MODEL_UNSET_GUIDE =
  "アプリ既定モデルが未設定です。設定 → モデル で既定モデルを選ぶか、入力欄の上のモデル名から使用するモデルを選んでください。";

/** 既定モデルのピッカーの 1 行。key null は「未設定」 */
export interface DefaultModelOption {
  key: string | null;
  name: string;
  /** ID 列に出す文字列（未設定は空） */
  detail: string;
  available: boolean;
  inCatalog: boolean;
}

/** 既定モデルのピッカーの候補。先頭は常に「未設定」で、その後に選択済みモデルを並べる */
export function defaultModelOptions(
  draft: AvailabilityDraft,
  catalog: RuntimeModelsResponse | null,
): DefaultModelOption[] {
  return [
    { key: null, name: UNSET_DEFAULT_MODEL_LABEL, detail: "", available: true, inCatalog: true },
    ...availabilityDefaultChoices(draft, catalog).map((choice) => ({
      key: choice.key,
      name: choice.name,
      detail: choice.key,
      available: choice.available,
      inCatalog: choice.inCatalog,
    })),
  ];
}

/** 既定モデルのピッカーの検索。名前と ID を見る（未設定は「未設定」の語で当たる） */
export function filterDefaultModelOptions(options: DefaultModelOption[], query: string): DefaultModelOption[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return options;
  return options.filter((option) => `${option.name} ${option.detail}`.toLowerCase().includes(needle));
}
