/**
 * アプリ DB に暗号化して保存した値 (各種 API キー・通知 Webhook・Cloudflare のトークン・環境変数のシークレット) を、
 * SDK (pi) に依存せずにすべて復号して集める。会話のエクスポートが未マスクの値を出さないための入力で、
 * 起動時にマスカーへ登録する経路も同じ関数を使う。AAD の (用途, 所有者) は各サービスと一致させる (docs/secrets.md)。
 */
import type {
  CloudflareSettingsRow,
  ContentSettingsRow,
  CustomProviderRow,
  NotificationSettingsRow,
  ProviderCredentialRow,
  PushKeyRow,
  PushSubscriptionRow,
  SecretRow,
  StoredAppSecret,
  VoiceInputSettingsRow,
} from "./app-db";
import { GITHUB_APP_SECRET_OWNER, GITHUB_APP_SECRET_SCOPE, type GithubSettingsRow } from "./github-settings";
import { githubAppKeyForms } from "./github-app-key";
import { MIN_SECRET_LENGTH } from "./redact";
import type { PushSubscriptionBody } from "./schema";
import { PUSH_VAPID_OWNER, pushSubscriptionOwner } from "./web-push";
import type { AppSecretCipher, AppSecretScope, SecretCipher } from "./secret-crypto";

/** 各サービスが AAD に使う固定の所有者名。変更すると保存済みの値を復号できなくなる */
const CONTENT_SETTINGS_OWNER = "apiKey";
const NOTIFICATION_WEBHOOK_OWNER = "webhookUrl";
const VOICE_INPUT_OWNER = "apiKey";
const CLOUDFLARE_TOKEN_NAME = "cloudflare-api-token";

/** AppDb のうち、暗号化して保存した値を列挙する読み出し。テストはこの形のスタブを渡す */
export interface StoredSecretReader {
  listProviderCredentials(): ProviderCredentialRow[];
  listCustomProviders(): CustomProviderRow[];
  readContentSettings(): ContentSettingsRow | undefined;
  listWebSearchProviderKeys(): { provider: string; secret: StoredAppSecret }[];
  readVoiceInputSettings(): VoiceInputSettingsRow | undefined;
  readGithubSettings(): GithubSettingsRow;
  getNotificationSettings(): NotificationSettingsRow | undefined;
  getPushKey(): PushKeyRow | undefined;
  listPushSubscriptions(): PushSubscriptionRow[];
  readCloudflareSettings(): CloudflareSettingsRow | undefined;
  listAllSecretValueRows(): SecretRow[];
}

export interface StoredSecretCiphers {
  /** APIキー / Webhook URL 用。master key が無いときは null */
  app: AppSecretCipher | null;
  /** 環境変数のシークレットと Cloudflare のトークン用。master key が無いときは null */
  secret: SecretCipher | null;
}

export interface StoredSecretValues {
  values: string[];
  /**
   * `values` のうち、各サービスが起動時にはマスカーへ登録しない分 (環境変数のシークレット・Cloudflare のトークン・Web 通知の端末)。
   * 他の値は、各サービスが復号の直後に自分で登録するため、ここから登録し直すと順序と件数が変わる。
   */
  unretainedAtStartup: string[];
  /** 暗号文があるのに復号できなかった件数 (master key 不在・誤鍵・破損)。値や所有者は載せない */
  undecryptable: number;
}

/** 購読は JSON で保存するため、伏せる対象の値だけを取り出す */
function pushSubscriptionSecrets(plaintext: string): string[] {
  const { endpoint, keys } = JSON.parse(plaintext) as PushSubscriptionBody;
  return [endpoint, keys.auth];
}

/**
 * 保存済みの暗号文を全件復号する。1 件の失敗で止めず、復号できなかった件数だけを返す
 * (呼び出し側が「一部でも復号できないなら出力しない」か「できる分だけ登録する」かを決める)。
 * DB を読めない (行の破損など) ときは例外のまま上へ出す。値が欠けたまま「秘密なし」とは扱わない。
 */
export function decryptStoredSecrets(reader: StoredSecretReader, ciphers: StoredSecretCiphers): StoredSecretValues {
  const values: string[] = [];
  const unretainedAtStartup: string[] = [];
  let undecryptable = 0;

  const app = (
    scope: AppSecretScope,
    owner: string,
    secret: StoredAppSecret | null | undefined,
    forms: (value: string) => string[] = (value) => [value],
  ): void => {
    if (!secret) return;
    try {
      if (!ciphers.app) throw new Error("no cipher");
      values.push(...forms(ciphers.app.decrypt(scope, owner, secret)));
    } catch {
      undecryptable += 1;
    }
  };
  const named = (name: string, kind: SecretRow["kind"], stored: StoredAppSecret | null): void => {
    if (!stored) return;
    try {
      if (!ciphers.secret) throw new Error("no cipher");
      const value = ciphers.secret.decrypt(kind, name, stored);
      values.push(value);
      unretainedAtStartup.push(value);
    } catch {
      undecryptable += 1;
    }
  };

  for (const row of reader.listProviderCredentials()) app("provider_credentials", row.provider, row);
  for (const row of reader.listCustomProviders()) app("custom_providers", row.provider, row);
  const content = reader.readContentSettings();
  if (content?.ciphertext && content.nonce && content.keyVersion !== null) {
    app("content_settings", CONTENT_SETTINGS_OWNER, {
      ciphertext: content.ciphertext,
      nonce: content.nonce,
      keyVersion: content.keyVersion,
    });
  }
  for (const row of reader.listWebSearchProviderKeys()) app("web_search_provider_keys", row.provider, row.secret);
  app("voice_input_settings", VOICE_INPUT_OWNER, reader.readVoiceInputSettings());
  app(GITHUB_APP_SECRET_SCOPE, GITHUB_APP_SECRET_OWNER, reader.readGithubSettings().app?.secret, githubAppKeyForms);
  app("notification_settings", NOTIFICATION_WEBHOOK_OWNER, reader.getNotificationSettings()?.webhook);
  app("push_keys", PUSH_VAPID_OWNER, reader.getPushKey());
  for (const row of reader.listPushSubscriptions()) {
    try {
      if (!ciphers.app) throw new Error("no cipher");
      const secrets = pushSubscriptionSecrets(
        ciphers.app.decrypt("push_subscriptions", pushSubscriptionOwner(row.id), row),
      );
      values.push(...secrets);
      unretainedAtStartup.push(...secrets);
    } catch {
      undecryptable += 1;
    }
  }
  const cloudflare = reader.readCloudflareSettings();
  if (cloudflare) named(CLOUDFLARE_TOKEN_NAME, "secret", cloudflare);
  for (const row of reader.listAllSecretValueRows()) {
    if (row.ciphertext === null || row.nonce === null || row.keyVersion === null) {
      // kind='secret' なのに暗号文が欠けた行は、復号できない値として数える
      undecryptable += 1;
      continue;
    }
    named(row.name, row.kind, { ciphertext: row.ciphertext, nonce: row.nonce, keyVersion: row.keyVersion });
  }
  return { values, unretainedAtStartup, undecryptable };
}

/**
 * 起動時に、まだマスカーへ登録されていない保存済みの秘密を登録する。環境変数のシークレット・Cloudflare のトークン・
 * Web 通知の端末は、使うまで復号しないため、ここで登録しないと再起動直後の出力から漏れる。他の値は各サービスが起動時に登録済みなので、
 * ここで登録し直さない (順序と件数を変えない)。復号できない値は登録できないので、件数だけを返す。
 */
export function retainStoredSecrets(
  reader: StoredSecretReader,
  ciphers: StoredSecretCiphers,
  retain: (value: string) => void,
): { retained: number; undecryptable: number } {
  const { unretainedAtStartup, undecryptable } = decryptStoredSecrets(reader, ciphers);
  let retained = 0;
  for (const value of unretainedAtStartup) {
    // 短い値は本文を軒並み [REDACTED] にするため登録しない (他のサービスと同じ方針)
    if (value.length < MIN_SECRET_LENGTH) continue;
    retain(value);
    retained += 1;
  }
  return { retained, undecryptable };
}
