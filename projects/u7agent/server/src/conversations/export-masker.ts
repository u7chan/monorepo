/**
 * 会話のエクスポート用のマスカー。SDK (pi) が無くても (モデル未設定でも) 動くよう、保護する値を
 * 環境変数・稼働中のマスカーの現在値・DB の暗号化ストアから自前で集める。復号できない秘密が 1 つでもあれば、
 * 未マスクの出力を防ぐために 503 で断る (docs/conversations-data.md)。
 */
import { httpError } from "../http";
import { createSecretMasker, MIN_SECRET_LENGTH, type SecretMasker } from "../redact";
import { collectSecretValues, extraSecretVarNames } from "../secret-guard";
import { decryptStoredSecrets, type StoredSecretCiphers, type StoredSecretReader } from "../stored-secrets";

export const EXPORT_SECRETS_UNAVAILABLE_ERROR =
  "暗号化して保存した値を復号できないため、会話をエクスポートできません。master key の設定 (U7AGENT_SECRET_MASTER_KEY) を確認してください";

/**
 * pi が無いと provider ごとの認証変数を引けないため、名前の末尾で秘密らしい環境変数も保護する。
 * 過剰に伏せる側へ倒れるだけなので、取りこぼしを避ける方を選ぶ。
 */
const SECRET_ENV_NAME = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE)$/;

function environmentSecretValues(env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>(collectSecretValues([], env, extraSecretVarNames(env)));
  for (const [name, value] of Object.entries(env)) {
    if (!SECRET_ENV_NAME.test(name)) continue;
    if (typeof value === "string" && value.trim() !== "" && value.length >= MIN_SECRET_LENGTH) values.add(value);
  }
  return [...values];
}

export interface ExportMaskerSources {
  env: NodeJS.ProcessEnv;
  /** 稼働中のマスカーが持つ値 (`runtime.secretValues()`)。pi が無いときは空 */
  runtimeSecrets: readonly string[];
  reader: StoredSecretReader;
  ciphers: StoredSecretCiphers;
}

/** エクスポート 1 回ぶんのマスカーを組み立てる。復号不能な秘密があれば 503 */
export function buildExportSecretMasker(sources: ExportMaskerSources): SecretMasker {
  const stored = decryptStoredSecrets(sources.reader, sources.ciphers);
  if (stored.undecryptable > 0) throw httpError(503, EXPORT_SECRETS_UNAVAILABLE_ERROR);
  // 保存済みの値は 8 文字未満を登録しない (短い値は本文を軒並み [REDACTED] にする。docs/secrets.md の方針)
  const storedLongEnough = stored.values.filter((value) => value.length >= MIN_SECRET_LENGTH);
  return createSecretMasker([
    ...environmentSecretValues(sources.env),
    ...sources.runtimeSecrets,
    ...storedLongEnough,
  ]);
}
