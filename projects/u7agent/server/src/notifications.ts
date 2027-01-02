/**
 * 会話通知 (Discord Webhook と Web 通知へ独立送信。Discord 設定・検証・専用マスクも集約)。
 * 失敗してもランを完了させるよう fire-and-forget で `SessionStore.finish()` を待たせない。
 */
import type { AppDb, NotificationSettingsRow, StoredAppSecret } from "./app-db";
import {
  APP_SECRET_MASTER_KEY_MESSAGE,
  appSecretAvailable,
  appSecretFailed,
  appSecretNotStored,
  appSecretUnevaluated,
  evaluateAppSecret,
  type AppSecretState,
} from "./app-secrets";
import { httpError, messageFor } from "./http";
import { createSecretMasker, REDACTED, type SecretMasker } from "./redact";
import { truncate } from "./session-projection";
import type { PendingQuestionKind } from "./session-record";
import { spaceIdOf } from "./spaces";
import type { AppSecretCipher } from "./secret-crypto";
import type { NotificationResult, NotificationsResponse, UpdateNotificationsBody } from "./schema";
import { META_GAP } from "./meta-text.js";
import { WebPushChannel, type PushMessage } from "./web-push";

/** Discord Webhook のタイムアウト。テスト送信も通常通知も同じ値を使う */
export const NOTIFICATION_TIMEOUT_MS = 5_000;
/** 通知本文に載せる最終応答の上限 (マスクしてから切り詰める) */
export const NOTIFICATION_BODY_MAX = 200;
/** 宛先の検証失敗。URL の値そのものは応答・ログへ出さない */
export const WEBHOOK_URL_ERROR = "Webhook URL は https://discord.com/api/webhooks/<id>/<token> の形だけを受け付けます";
export const BASE_URL_ERROR = "Base URL は http(s) の origin だけを受け付けます";
/** Webhook URL は保存済みだが復号できないときの、送信を止める文言 (応答にもそのまま載せる) */
export const WEBHOOK_UNAVAILABLE_MESSAGE =
  "保存済みの Webhook URL を復号できないため通知を送信できません。URL を再入力してください";
/** runtime が無い起動で URL を保存・置換しようとしたときの文言 (復号した値を使う経路が無い) */
export const WEBHOOK_RUNTIME_UNAVAILABLE_MESSAGE = "ランタイムが利用できないため、Webhook URL を変更できません";
/** 復号した URL を AAD に結び付ける所有者。変更すると保存済みの URL を復号できなくなる */
const WEBHOOK_SECRET_OWNER = "webhookUrl";
/** 変更前の URL もマスクできるよう、置換対象は直近の数件だけメモリに持つ */
const MAX_KNOWN_URLS = 8;
/** 未知の URL でも `/api/webhooks/…` 以降は潰す (応答・ログ・例外の最終防波堤) */
const WEBHOOK_PATH_PATTERN = /\/api\/webhooks\/[^\s"'<>`)\]}]+/g;
/** Discord のエラー本文を読む上限。超える応答は原文を解釈しない */
const DISCORD_ERROR_BODY_MAX = 4_096;

export interface NotificationServiceOptions {
  db: AppDb;
  /** セッションと同じ secret masker (API キーを通知本文へ広げない) */
  masker?: SecretMasker | null;
  /** 送信のテスト用。省略時は globalThis.fetch */
  fetchImpl?: typeof fetch;
  /** タイムアウトの上書き (テスト用)。既定は NOTIFICATION_TIMEOUT_MS */
  timeoutMs?: number;
  /** master key が無い / 不正なときは null。保存と復号は 503 / 未設定表示にする */
  cipher?: AppSecretCipher | null;
  /**
   * SDK ランタイムを初期化できたか。false のときは復号せず、保存済みの URL を「未評価」にする
   * (復号した値を使う経路が無いため、メモリにも残さない)。URL の保存・置換も 503 にする。
   */
  runtimeAvailable?: boolean;
  /**
   * 復号・暗号化した URL を共通マスカーへ登録する。通知層の `#mask` だけでは、他機能の 400 / 503 応答や
   * ログへ値が広がる経路を覆えない。
   */
  retainSecret?: (value: string) => void;
}

/** ラン完了通知の中身 (マスク前の生値) */
export interface SessionNotificationInput {
  sessionId: string;
  /** 会話の所属スペース。未指定・不正は通知層が既定として扱う (通知を失わない) */
  spaceId?: string;
  title: string;
  agentName: string;
  /** 最終 assistant の本文 */
  body: string;
  durationMs: number;
  toolCalls: number;
}

/** 質問・承認の通知の中身 (マスク前の生値) */
export interface QuestionNotificationInput {
  sessionId: string;
  /** 会話の所属スペース。未指定・不正は通知層が既定として扱う (通知を失わない) */
  spaceId?: string;
  title: string;
  agentName: string;
  kind: PendingQuestionKind;
  questionCount: number;
  /** 最初の質問の本文。会話の通知が Off のときは undefined (タイトルも載せない) */
  question?: string;
}

/** 待機の種別ごとの見出し。`withoutTitle` は会話の通知が Off のときに単独で出す */
const QUESTION_HEADINGS: Record<PendingQuestionKind, { withoutTitle: string; withTitle: string }> = {
  ask_user: { withoutTitle: "❓ 質問があります", withTitle: "❓ 回答待ち" },
  network_access: { withoutTitle: "🔐 外部通信の許可が必要です", withTitle: "🔐 通信の許可待ち" },
  publish_content: { withoutTitle: "🔐 公開の承認が必要です", withTitle: "🔐 公開の承認待ち" },
  github_pull_request: {
    withoutTitle: "🔐 GitHub への公開の承認が必要です",
    withTitle: "🔐 GitHub への公開の承認待ち",
  },
  github_comment: {
    withoutTitle: "🔐 GitHub への投稿の承認が必要です",
    withTitle: "🔐 GitHub への投稿の承認待ち",
  },
  github_review: {
    withoutTitle: "🔐 GitHub へのレビューの承認が必要です",
    withTitle: "🔐 GitHub へのレビューの承認待ち",
  },
  github_issue: {
    withoutTitle: "🔐 GitHub の Issue に書き込む承認が必要です",
    withTitle: "🔐 GitHub の Issue に書き込む承認待ち",
  },
};

/**
 * Discord の正規の宛先だけを許可する (SSRF / リダイレクト対策)。host 固定・パスは 2 セグメントで、
 * userinfo / クエリ / フラグメント / 非標準ポートは拒否する。例外へ URL を入れない。
 */
export function normalizeWebhookUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw httpError(400, WEBHOOK_URL_ERROR);
  }
  if (url.protocol !== "https:" || url.hostname !== "discord.com" || url.port !== "") {
    throw httpError(400, WEBHOOK_URL_ERROR);
  }
  if (url.username || url.password || url.search || url.hash) throw httpError(400, WEBHOOK_URL_ERROR);
  const segments = url.pathname.split("/");
  // ["", "api", "webhooks", "<id>", "<token>"]
  if (segments.length !== 5 || segments[1] !== "api" || segments[2] !== "webhooks") {
    throw httpError(400, WEBHOOK_URL_ERROR);
  }
  if (!isWebhookSegment(segments[3]) || !isWebhookSegment(segments[4])) throw httpError(400, WEBHOOK_URL_ERROR);
  // 保存は正規化した値に揃える (大文字ホストや末尾スラッシュの表記ゆれを持ち込まない)
  return url.href;
}

/** id / token は base64url 相当の文字だけ。パーセントエンコードやパス区切りを混ぜない */
function isWebhookSegment(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value);
}

/** 通知から開く URL のベース。origin だけを許可し、空は「リンクを載せない」を表す */
export function normalizeBaseUrl(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  // URL パーサはタブ・改行を黙って落とすため、制御文字は parse の前に弾く
  if (hasControlChars(value)) throw httpError(400, BASE_URL_ERROR);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw httpError(400, BASE_URL_ERROR);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw httpError(400, BASE_URL_ERROR);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw httpError(400, BASE_URL_ERROR);
  }
  return url.origin;
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Webhook URL を [REDACTED] へ潰す。既知の URL (現在 + 直前に保存した値) は全体を、
 * 未知の値でも `/api/webhooks/…` 以降はパス部分を潰す。
 */
export function maskWebhook(text: string, knownUrls: readonly string[] = []): string {
  let result = text;
  for (const url of knownUrls) {
    if (url && result.includes(url)) result = result.split(url).join(REDACTED);
  }
  return result.replace(WEBHOOK_PATH_PATTERN, REDACTED);
}

/**
 * 通知本文のリンク。`space` は開くスペースの明示で、保存値に依存せずその会話の所属で開くために載せる。
 * baseUrl 未設定なら undefined (リンク行ごと出さない)。spaceId が undefined のときは付けない。
 */
export function deepLink(baseUrl: string | null | undefined, sessionId: string, spaceId?: string): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const url = new URL(`/s/${encodeURIComponent(sessionId)}`, baseUrl);
    if (spaceId !== undefined) url.searchParams.set("space", spaceId);
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * 通知に載せるスペース。通知層で正規化するのは、不正値で fire-and-forget の外へ例外を出さないため
 * (notifyCompleted は待たない)。検証できない値は通知ごと落とさず、`?space=` なしで送る。
 */
function spaceOfNotification(spaceId: string | undefined): string | undefined {
  try {
    return spaceIdOf(spaceId);
  } catch {
    return undefined;
  }
}

/** Discord の retry_after は秒 (小数)。表示用に切り上げ、読めない値は載せない */
function retryAfterSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.ceil(value);
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds}秒`;
  if (minutes < 60) return `${minutes}分${seconds % 60}秒`;
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

/** 送信先に依らない通知の中身 (マスクと切り詰めの後) */
interface NotificationContent {
  title: string;
  lines: string[];
  sessionId: string;
  spaceId: string | undefined;
}

export class NotificationService {
  /** Web 通知の送信先。Discord の有効 / 無効とは独立に、登録された端末へ送る */
  readonly push: WebPushChannel;
  #db: AppDb;
  #masker: SecretMasker;
  #fetch: typeof fetch;
  #timeoutMs: number;
  /** 現在 + 直前に保存した Webhook URL (マスク用) */
  #knownUrls: string[];
  #cipher: AppSecretCipher | null;
  #runtimeAvailable: boolean;
  #retainSecret: (value: string) => void;
  /** 復号済みの Webhook URL。GET では復号しないため、起動時と保存 / 置換の結果だけを持つ */
  #webhookUrl: string | null = null;
  #webhookState: AppSecretState = appSecretNotStored();
  /** 送信開始ごとに増える世代。古い完了で新しい直近結果を上書きしない */
  #generation = 0;
  #closed = false;

  constructor({
    db,
    masker,
    fetchImpl,
    timeoutMs,
    cipher,
    runtimeAvailable,
    retainSecret,
  }: NotificationServiceOptions) {
    this.#db = db;
    this.#masker = masker ?? createSecretMasker([]);
    this.#fetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.#timeoutMs = timeoutMs ?? NOTIFICATION_TIMEOUT_MS;
    this.#cipher = cipher ?? null;
    this.#runtimeAvailable = runtimeAvailable ?? true;
    this.#retainSecret = retainSecret ?? (() => {});
    this.#knownUrls = [];
    this.push = new WebPushChannel({
      db,
      cipher: this.#cipher,
      runtimeAvailable: this.#runtimeAvailable,
      fetchImpl: this.#fetch,
      timeoutMs: this.#timeoutMs,
      retainSecret: this.#retainSecret,
    });
    // 再起動直後も送信とマスクができるように、起動時に 1 回だけ復号する (DB が使えないときは health が理由を持つ)
    try {
      const stored = db.getNotificationSettings()?.webhook;
      if (stored) this.#evaluateWebhook(stored);
    } catch {
      // 通知のために起動を止めない。GET で初めて暗号文を確認した行は未評価として返す
      this.#webhookUrl = null;
      this.#webhookState = appSecretUnevaluated();
    }
  }

  #evaluateWebhook(secret: StoredAppSecret): void {
    const { value, state } = evaluateAppSecret({
      cipher: this.#cipher,
      runtimeAvailable: this.#runtimeAvailable,
      scope: "notification_settings",
      owner: WEBHOOK_SECRET_OWNER,
      secret,
      retain: (value) => this.#retainSecret(value),
    });
    this.#webhookUrl = value;
    this.#webhookState = state;
    if (value === null) return;
    try {
      this.#remember(value);
    } catch {
      this.#webhookState = appSecretFailed();
    }
  }

  /** GET / PUT の応答。保存済み URL もその断片も返さない (write-only) */
  settings(): NotificationsResponse {
    const settings = this.#read();
    const configured = settings.webhook !== null;
    return {
      enabled: settings.enabled,
      askUser: settings.askUser,
      provider: "discord",
      configured,
      // 未設定は「復号の失敗」ではないので、評価済みの利用不可として扱う
      webhookAvailable: configured && this.#webhookState.keyAvailable,
      webhookEvaluated: configured ? this.#webhookState.keyEvaluated : true,
      webhookErrorMessage: configured ? this.#webhookState.keyErrorMessage : null,
      ...(settings.baseUrl ? { baseUrl: settings.baseUrl } : {}),
      ...(settings.lastResult ? { lastResult: settings.lastResult } : {}),
      push: this.push.status(),
    };
  }

  /**
   * 設定の保存。宛先とベース URL を検証し、URL は暗号化してから書く。保存時に送信テストはしない。
   * 実効 URL の更新は DB 確定後だけ行う (検証や DB で失敗した要求が送信先を変えないようにする)。
   */
  save(input: UpdateNotificationsBody): NotificationsResponse {
    const current = this.#read();
    const next: NotificationSettingsRow = { ...current };
    let pendingUrl: { url: string | null } | undefined;
    if (input.enabled !== undefined) next.enabled = input.enabled;
    // 旧クライアントの PUT (askUser 省略) は保存値を維持し、既定の補完は読み取り側だけで行う
    if (input.askUser !== undefined) next.askUser = input.askUser;
    if (input.webhookUrl !== undefined) {
      // 復号できない保存値は「別の URL がある」として扱い、直近結果を捨てる
      if (input.webhookUrl === null) {
        next.webhook = null;
        next.lastResult = current.webhook !== null ? null : next.lastResult;
        pendingUrl = { url: null };
      } else {
        const webhookUrl = normalizeWebhookUrl(input.webhookUrl);
        // runtime が無い起動では復号した値を使う経路が無いため、新しい URL を保持しない
        if (!this.#runtimeAvailable) throw httpError(503, WEBHOOK_RUNTIME_UNAVAILABLE_MESSAGE);
        const encrypted = this.#requireCipher().encrypt("notification_settings", WEBHOOK_SECRET_OWNER, webhookUrl);
        // 他の応答・ログへ広がらないよう、DB へ書く前に共通マスカーへ登録する
        this.#retainSecret(webhookUrl);
        next.webhook = encrypted;
        next.lastResult = webhookUrl !== this.#webhookUrl ? null : next.lastResult;
        pendingUrl = { url: webhookUrl };
      }
    }
    if (input.baseUrl !== undefined) {
      const baseUrl = input.baseUrl === null ? undefined : normalizeBaseUrl(input.baseUrl);
      next.baseUrl = baseUrl ?? null;
    }
    this.#db.saveNotificationSettings(next);
    if (pendingUrl) this.#commitWebhook(pendingUrl.url);
    return this.settings();
  }

  /** DB 確定後に実効 URL と評価状態を差し替える。変わったときだけ世代を進めて直近結果を捨てる */
  #commitWebhook(webhookUrl: string | null): void {
    const changed = webhookUrl !== this.#webhookUrl;
    if (changed) {
      this.#generation += 1;
      if (this.#webhookUrl) this.#remember(this.#webhookUrl);
      if (webhookUrl) this.#remember(webhookUrl);
    }
    this.#webhookUrl = webhookUrl;
    this.#webhookState = webhookUrl ? appSecretAvailable() : appSecretNotStored();
  }

  /** 保存済み設定で 1 通送る (通知の有効 / 無効に関係なく実行できる) */
  async test(): Promise<NotificationResult> {
    const settings = this.#read();
    if (!settings.webhook) throw httpError(400, "Webhook URL が設定されていません");
    return this.#send(this.#requireWebhook(), testPayload());
  }

  /** ラン完了通知。fire-and-forget で、例外は送信先ごとに握る (呼び出し側のランを止めない) */
  notifySession(input: SessionNotificationInput): void {
    this.#deliver(() => this.#sessionContent(input));
  }

  /** 質問・承認の通知。fire-and-forget で、例外は送信先ごとに握る (質問の登録・回答を止めない) */
  notifyQuestion(input: QuestionNotificationInput): void {
    this.#deliver((settings) => (settings.askUser ? this.#questionContent(input) : undefined));
  }

  /** 送信中のままプロセスを閉じるときに呼ぶ。以後の結果は記録しない */
  close(): void {
    this.#closed = true;
    this.push.close();
  }

  /** 有効な送信先へ同時に送る。片方の失敗や遅延をもう片方へ波及させない */
  #deliver(compose: (settings: NotificationSettingsRow) => NotificationContent | undefined): void {
    try {
      const settings = this.#read();
      const content = compose(settings);
      if (!content) return;
      void this.#guard("Discord 通知", () => this.#deliverDiscord(settings, content));
      void this.#guard("Web 通知", () => this.push.broadcast(content.sessionId, pushMessage(content)));
    } catch (error) {
      console.warn(`[u7agent] 通知を送信できません: ${this.#mask(messageFor(error))}`);
    }
  }

  /** 送信の失敗は直近結果に残る。ここで握るのは設定が読めない等の想定外だけ */
  async #guard(label: string, send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      console.warn(`[u7agent] ${label}を送信できません: ${this.#mask(messageFor(error))}`);
    }
  }

  async #deliverDiscord(settings: NotificationSettingsRow, content: NotificationContent): Promise<void> {
    if (!settings.enabled || !settings.webhook) return;
    if (!this.#webhookUrl) {
      this.#recordUnavailable();
      return;
    }
    const link = deepLink(settings.baseUrl, content.sessionId, content.spaceId);
    const description = [...content.lines, ...(link ? [link] : [])].join("\n");
    await this.#send(this.#webhookUrl, { embeds: [{ title: content.title, description }] });
  }

  #sessionContent(input: SessionNotificationInput): NotificationContent {
    const title = this.#mask(input.title) || "無題の会話";
    const summary = [this.#mask(input.agentName), formatDuration(input.durationMs), `ツール ${input.toolCalls}件`]
      .filter(Boolean)
      .join(META_GAP);
    // マスクしてから切り詰める (逆順だと上限の境界でキーの末尾が欠ける)
    const body = truncate(this.#mask(input.body), NOTIFICATION_BODY_MAX);
    return {
      title: `✅ 完了  ${title}`,
      lines: [summary, body].filter(Boolean),
      sessionId: input.sessionId,
      spaceId: spaceOfNotification(input.spaceId),
    };
  }

  #questionContent(input: QuestionNotificationInput): NotificationContent {
    // 会話の通知が Off の会話ではタイトルも質問文も載せず、何が起きたかとリンクだけを送る
    const body = input.question === undefined ? "" : truncate(this.#mask(input.question), NOTIFICATION_BODY_MAX);
    const summary = [this.#mask(input.agentName), input.kind === "ask_user" ? `質問 ${input.questionCount}件` : ""]
      .filter(Boolean)
      .join(META_GAP);
    const heading = QUESTION_HEADINGS[input.kind];
    return {
      title:
        input.question === undefined
          ? heading.withoutTitle
          : `${heading.withTitle}  ${this.#mask(input.title) || "無題の会話"}`,
      lines: [summary, body].filter(Boolean),
      sessionId: input.sessionId,
      spaceId: spaceOfNotification(input.spaceId),
    };
  }

  async #send(webhookUrl: string, payload: unknown): Promise<NotificationResult> {
    // 送信の開始時点で世代を進める (この送信の結果だけを直近結果の候補にする)
    this.#generation += 1;
    const generation = this.#generation;
    const result = await this.#post(webhookUrl, payload);
    this.#record(generation, result);
    return result;
  }

  async #post(webhookUrl: string, payload: unknown): Promise<NotificationResult> {
    const startedAt = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    timer.unref?.();
    try {
      const response = await this.#fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        // 3xx を追わない (リダイレクト先へトークンを転送しない)
        redirect: "error",
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      const at = Date.now();
      if (response.ok) return { ok: true, status: response.status, latencyMs, at };
      return { ok: false, status: response.status, latencyMs, at, ...(await this.#discordError(response)) };
    } catch {
      // 例外のメッセージは返さない (URL が混ざり得る。app.ts の onError がそのまま応答本文へ載せる経路がある)
      const seconds = Math.max(1, Math.round(this.#timeoutMs / 1000));
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        at: Date.now(),
        message: timedOut ? `Discord へ接続できません（${seconds} 秒でタイムアウト）` : "Discord へ接続できません",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Discord のエラー本文から code / message だけを取り出す (原文は返さない)。
   * 429 のときだけ retry_after (秒) を切り上げて載せ、他の status では本文にあっても無視する。
   */
  async #discordError(response: Response): Promise<{ message?: string; code?: number; retryAfter?: number }> {
    try {
      const text = await response.text();
      if (text.length > DISCORD_ERROR_BODY_MAX) return {};
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object") return {};
      const record = parsed as Record<string, unknown>;
      const code = typeof record.code === "number" ? record.code : undefined;
      const message = typeof record.message === "string" ? this.#mask(record.message) : undefined;
      const retryAfter = response.status === 429 ? retryAfterSeconds(record.retry_after) : undefined;
      return {
        ...(message ? { message } : {}),
        ...(code === undefined ? {} : { code }),
        ...(retryAfter === undefined ? {} : { retryAfter }),
      };
    } catch {
      return {};
    }
  }

  /** 復号できない URL では送信せず、固定文言の失敗として直近結果に残す (世代は送信と同じく進める) */
  #recordUnavailable(): void {
    this.#generation += 1;
    this.#record(this.#generation, {
      ok: false,
      latencyMs: 0,
      at: Date.now(),
      message: this.#webhookState.keyErrorMessage ?? WEBHOOK_UNAVAILABLE_MESSAGE,
    });
  }

  /** 直近結果は通常通知とテストで共通の 1 件。送信開始の世代で新しい方を優先する */
  #record(generation: number, result: NotificationResult): void {
    if (this.#closed || generation !== this.#generation) return;
    try {
      this.#db.saveNotificationSettings({ ...this.#read(), lastResult: result });
    } catch (error) {
      console.warn(`[u7agent] 通知の直近結果を保存できません: ${this.#mask(messageFor(error))}`);
    }
  }

  #read(): NotificationSettingsRow {
    return (
      this.#db.getNotificationSettings() ?? {
        enabled: false,
        askUser: true,
        webhook: null,
        baseUrl: null,
        lastResult: null,
      }
    );
  }

  /** 復号済みの URL。無いときは保存済みの URL を使えない理由を 503 で返す */
  #requireWebhook(): string {
    if (this.#webhookUrl) return this.#webhookUrl;
    throw httpError(
      503,
      this.#webhookState.keyErrorMessage ??
        (this.#cipher ? WEBHOOK_UNAVAILABLE_MESSAGE : APP_SECRET_MASTER_KEY_MESSAGE),
    );
  }

  #requireCipher(): AppSecretCipher {
    if (!this.#cipher) throw httpError(503, APP_SECRET_MASTER_KEY_MESSAGE);
    return this.#cipher;
  }

  #mask(text: string): string {
    return maskWebhook(this.#masker.mask(text), this.#knownUrls);
  }

  #remember(webhookUrl: string): void {
    this.#knownUrls = [webhookUrl, ...this.#knownUrls.filter((url) => url !== webhookUrl)].slice(0, MAX_KNOWN_URLS);
  }
}

/** 暗号化後の上限が約 4 KB の Web 通知に収まるよう、長さの制限が無い見出しと要約も切り詰める */
function pushMessage({ title, lines, sessionId, spaceId }: NotificationContent): PushMessage {
  return {
    title: truncate(title, NOTIFICATION_BODY_MAX),
    body: lines.map((line) => truncate(line, NOTIFICATION_BODY_MAX)).join("\n"),
    tag: sessionId,
    sessionId,
    ...(spaceId === undefined ? {} : { spaceId }),
  };
}

/** テスト送信の本文。実通知と区別できるようにする */
function testPayload(): unknown {
  return {
    embeds: [
      {
        title: "🧪 テスト通知  u7agent",
        description: "このメッセージは設定の「テスト送信」から送信されました。\nWebhook URL は正常に動作しています。",
      },
    ],
  };
}
