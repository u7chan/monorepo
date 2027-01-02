/**
 * 設定 → GitHub のサービス。GitHub App の登録（Manifest と手入力）と承認用の PIN を持つ。秘密鍵は AEAD で
 * アプリ DB に保存し、復号した値はメモリと中継にだけ渡す。契約は docs/github-relay.md を正とする。
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { StoredAppSecret } from "./app-db";
import {
  APP_SECRET_NOT_STORED_MESSAGE,
  appSecretAvailable,
  appSecretNotStored,
  appSecretUnevaluated,
  evaluateAppSecret,
  type AppSecretState,
} from "./app-secrets";
import { createPinVerifier, hashPin, type StoredPin } from "./approval-pin";
import { readCappedBody } from "./bounded-body";
import { httpError } from "./errors";
import { githubAppKeyForms, normalizeGithubAppKey, parseGithubAppKey } from "./github-app-key";
import type { GithubRelayClient } from "./github-relay/client";
import { startRequestDeadline } from "./request-deadline";
import type { GithubAppCheckResponse, GithubManifestResponse, GithubSettingsResponse } from "./schema";
import type { AppSecretCipher } from "./secret-crypto";
import { SerialLock } from "./serial-lock";

/** 変更すると保存済みの鍵を復号できなくなる */
export const GITHUB_APP_SECRET_SCOPE = "github_app" as const;
export const GITHUB_APP_SECRET_OWNER = "privateKey";

/** GitHub の画面に最初に入る名前。GitHub 全体で重複できないので、画面で変えられる */
const APP_NAME_PREFIX = "u7agent";
/** App の紹介ページに出る URL。配備先の URL を外へ出さないため、固定の値にする */
const APP_HOMEPAGE = "https://github.com";
const MANIFEST_TTL_MS = 60 * 60_000;
const CONVERSION_TIMEOUT_MS = 15_000;
const MAX_CONVERSION_BYTES = 256 * 1024;

const ConversionSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string().regex(/^[A-Za-z0-9-]+$/),
  pem: z.string().min(1),
});

export interface GithubSettingsRow {
  pin: StoredPin | null;
  app: { appId: string; slug: string | null; secret: StoredAppSecret } | null;
  publishEnabled: boolean;
}

export interface GithubSettingsDb {
  readGithubSettings(): GithubSettingsRow;
  saveGithubPin(pin: StoredPin): void;
  saveGithubApp(app: { appId: string; slug: string | null; secret: StoredAppSecret }): void;
  saveGithubAppSlug(slug: string): void;
  deleteGithubApp(): void;
  saveGithubPublishEnabled(enabled: boolean): void;
}

export interface GithubSettingsOptions {
  db: GithubSettingsDb;
  runtimeAvailable: boolean;
  retainSecret: (value: string) => void;
  cipher: AppSecretCipher | null;
  /** 未設定の配備では undefined。登録はできるが、確認と公開はできない */
  relay: Pick<GithubRelayClient, "checkApp" | "syncApp"> | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface GithubAppRegistration {
  appId: string;
  privateKey: string;
}

export class GithubSettingsService {
  readonly #options: GithubSettingsOptions;
  readonly #verifyPin: (pin: string) => Promise<void>;
  readonly #now: () => number;
  readonly #lock = new SerialLock();
  /** 作成の途中の `state` と期限。最後に始めた 1 件だけを受け付け、PIN か登録が変わったら捨てる */
  #pendingManifest: { state: string; expiresAt: number } | undefined;
  #app: GithubAppRegistration | null = null;
  #keyState: AppSecretState = appSecretUnevaluated();
  #onRevoke: () => void = () => {};

  constructor(options: GithubSettingsOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#verifyPin = createPinVerifier({ read: () => options.db.readGithubSettings().pin, now: this.#now });
  }

  settings(): GithubSettingsResponse {
    const { pin, app, publishEnabled } = this.#options.db.readGithubSettings();
    return {
      relayConfigured: this.#options.relay !== undefined,
      registrable: this.#registrable(),
      pinSet: pin !== null,
      app: app ? { appId: app.appId, slug: app.slug } : null,
      keyAvailable: app !== null && this.#keyState.keyAvailable,
      keyErrorMessage: app ? this.#keyState.keyErrorMessage : null,
      publishEnabled,
    };
  }

  /** 中継へ渡す登録。DB を読まず、起動時と変更時に復号した値を返す */
  registration(): GithubAppRegistration | null {
    return this.#app;
  }

  /** 起動時の復号。DB を読めなければ未評価のままにする */
  async applyStored(): Promise<void> {
    await this.#lock.run(async () => {
      const { cipher, runtimeAvailable, retainSecret } = this.#options;
      let app: GithubSettingsRow["app"];
      try {
        app = this.#options.db.readGithubSettings().app;
      } catch {
        console.error("[u7agent] github settings unavailable");
        return;
      }
      const { value, state } = evaluateAppSecret({
        cipher,
        runtimeAvailable,
        scope: GITHUB_APP_SECRET_SCOPE,
        owner: GITHUB_APP_SECRET_OWNER,
        secret: app?.secret ?? null,
        retain: (value) => githubAppKeyForms(value).forEach(retainSecret),
      });
      this.#keyState = state;
      this.#app = app && value !== null ? { appId: app.appId, privateKey: value } : null;
    });
  }

  /** 登録済みの App を中継へ渡す。失敗しても、中継を使う直前にやり直される */
  async syncRelay(): Promise<void> {
    await this.#options.relay?.syncApp().catch(() => {
      console.warn("[u7agent] github relay is not reachable yet");
    });
  }

  /** 最初の設定だけは、今の PIN なしで受け付ける */
  setPin(input: { currentPin?: string | undefined; newPin: string }): Promise<GithubSettingsResponse> {
    return this.#lock.run(async () => {
      if (this.#options.db.readGithubSettings().pin) await this.#verifyPin(input.currentPin ?? "");
      this.#store(await hashPin(input.newPin), (pin) => this.#options.db.saveGithubPin(pin));
      this.#pendingManifest = undefined;
      return this.settings();
    });
  }

  /** 止めたときと、App が変わったときに呼ぶ。会話の承認待ちを無効にするために使う */
  onRevoke(listener: () => void): void {
    this.#onRevoke = listener;
  }

  /** 会話から GitHub を使えない理由。DB を読めないときも使わせない */
  publishBlockedReason(): string | undefined {
    const setup = "設定 → GitHub（/settings/github）";
    if (!this.#options.relay) return "GitHub 中継が設定されていないため、この環境では GitHub を使えません";
    let row: GithubSettingsRow;
    try {
      row = this.#options.db.readGithubSettings();
    } catch {
      return "GitHub の設定を読めないため、GitHub を使えません";
    }
    if (!this.#app || !row.pin) return `${setup} で、GitHub App の登録と承認用の PIN の設定が済んでいません`;
    return row.publishEnabled ? undefined : `${setup} で、会話からの GitHub 利用が無効になっています`;
  }

  /** 有効にするときだけ PIN を確かめる。止める向きは待たせない */
  setPublishEnabled(input: { enabled: boolean; pin?: string | undefined }): Promise<GithubSettingsResponse> {
    return this.#lock.run(async () => {
      if (input.enabled) await this.#verifyPin(input.pin ?? "");
      this.#store(input.enabled, (value) => this.#options.db.saveGithubPublishEnabled(value));
      if (!input.enabled) this.#onRevoke();
      return this.settings();
    });
  }

  /** 承認の直前に呼ぶ */
  requirePin(pin: string): Promise<void> {
    return this.#lock.run(() => this.#verifyPin(pin));
  }

  putApp(input: GithubAppRegistration & { pin: string }): Promise<GithubSettingsResponse> {
    return this.#lock.run(async () => {
      await this.#verifyPin(input.pin);
      this.#requireRegistrable();
      this.#register({ appId: input.appId, privateKey: input.privateKey }, null);
      await this.syncRelay();
      return this.settings();
    });
  }

  deleteApp(pin: string): Promise<GithubSettingsResponse> {
    return this.#lock.run(async () => {
      await this.#verifyPin(pin);
      this.#store(undefined, () => this.#options.db.deleteGithubApp());
      this.#app = null;
      this.#keyState = appSecretNotStored();
      this.#pendingManifest = undefined;
      this.#onRevoke();
      await this.syncRelay();
      return this.settings();
    });
  }

  /** 画面が GitHub へ送るフォームの中身。`origin` は、作成後に戻る画面のもの */
  startManifest(input: { pin: string; origin: string }): Promise<GithubManifestResponse> {
    return this.#lock.run(async () => {
      await this.#verifyPin(input.pin);
      // 作成した後で保存できないと、鍵を失う
      this.#requireRegistrable();
      const state = randomBytes(32).toString("base64url");
      this.#pendingManifest = { state, expiresAt: this.#now() + MANIFEST_TTL_MS };
      const manifest = {
        name: `${APP_NAME_PREFIX}-${randomBytes(3).toString("hex")}`,
        url: APP_HOMEPAGE,
        redirect_url: `${input.origin}/settings/github`,
        public: false,
        default_permissions: { contents: "write", pull_requests: "write", issues: "write", metadata: "read" },
      };
      return { action: `https://github.com/settings/apps/new?state=${state}`, manifest: JSON.stringify(manifest) };
    });
  }

  /** GitHub から戻った後の登録。PIN は作成を始めるときに確かめ、ここでは使い捨ての `state` で照合する */
  completeManifest(input: { code: string; state: string }): Promise<GithubSettingsResponse> {
    return this.#lock.run(async () => {
      const pending = this.#pendingManifest;
      if (!pending || pending.state !== input.state || pending.expiresAt <= this.#now()) {
        throw httpError(409, "作成の受付が終わっています。もう一度 [GitHub App を作成] から始めてください");
      }
      this.#pendingManifest = undefined;
      const created = await this.#convert(input.code);
      try {
        this.#register({ appId: String(created.id), privateKey: created.pem }, created.slug);
      } catch (error) {
        console.error("[u7agent] github app was created but could not be stored");
        throw error;
      }
      await this.syncRelay();
      return this.settings();
    });
  }

  async check(signal?: AbortSignal): Promise<GithubAppCheckResponse> {
    const { relay, db } = this.#options;
    if (!relay) throw httpError(409, "GitHub 中継が設定されていません");
    if (!this.#app) throw httpError(409, "GitHub App が登録されていません");
    const { appId } = this.#app;
    const { slug, repositories, problem, issues } = await relay.checkApp(signal);
    // 確認の間に登録が変わっていたら、別の App の名前を書かない
    if (this.#app?.appId === appId && db.readGithubSettings().app?.slug !== slug) db.saveGithubAppSlug(slug);
    return { slug, problem, issues, repositories: repositories.map(({ owner, repo }) => `${owner}/${repo}`) };
  }

  #registrable(): boolean {
    return this.#options.runtimeAvailable && this.#options.cipher !== null;
  }

  #requireRegistrable(): void {
    if (!this.#options.runtimeAvailable) {
      throw httpError(503, "ランタイムが利用できないため、GitHub App を登録できません");
    }
    if (!this.#options.cipher) throw httpError(503, APP_SECRET_NOT_STORED_MESSAGE);
  }

  #register(input: GithubAppRegistration, slug: string | null): void {
    const app = { appId: input.appId, privateKey: normalizeGithubAppKey(input.privateKey) };
    if (!parseGithubAppKey(app.privateKey)) {
      throw httpError(400, "秘密鍵を読めません。GitHub で発行した PEM を、BEGIN から END の行まで貼り付けてください");
    }
    githubAppKeyForms(app.privateKey).forEach(this.#options.retainSecret);
    this.#requireRegistrable();
    const secret = this.#options.cipher!.encrypt(GITHUB_APP_SECRET_SCOPE, GITHUB_APP_SECRET_OWNER, app.privateKey);
    this.#store({ appId: app.appId, slug, secret }, (value) => this.#options.db.saveGithubApp(value));
    this.#app = app;
    this.#keyState = appSecretAvailable();
    this.#pendingManifest = undefined;
    this.#onRevoke();
  }

  #store<T>(value: T, save: (value: T) => void): void {
    try {
      save(value);
    } catch {
      console.warn("[u7agent] github settings save failed");
      throw httpError(503, "GitHub の設定をアプリデータ（SQLite）へ保存できませんでした");
    }
  }

  async #convert(code: string): Promise<z.infer<typeof ConversionSchema>> {
    const deadline = startRequestDeadline(CONVERSION_TIMEOUT_MS);
    const failure =
      "GitHub App の情報を受け取れませんでした。GitHub で App を確認し、残っていれば手入力で登録してください";
    try {
      const response = await (this.#options.fetchImpl ?? fetch)(
        `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
        {
          method: "POST",
          headers: { Accept: "application/vnd.github+json", "User-Agent": "u7agent" },
          redirect: "error",
          signal: deadline.signal,
        },
      );
      // 応答は秘密鍵を含むので、失敗してもログに出さない
      const text = await readCappedBody(response, MAX_CONVERSION_BYTES);
      if (!response.ok || text === undefined) throw httpError(502, failure);
      return ConversionSchema.parse(JSON.parse(text));
    } catch {
      throw httpError(502, failure);
    } finally {
      deadline.clear();
    }
  }
}
