/** GitHub App の資格情報の検証。BFF の登録と、中継の受け取りで同じ規則を使う。 */
import { createHash, createPrivateKey, type KeyObject } from "node:crypto";

export interface GithubAppCredentials {
  /** App ID か Client ID */
  appId: string;
  privateKey: KeyObject;
}

/** 形が違えば undefined。元の例外は鍵の断片を含み得るので返さない */
export function parseGithubAppKey(pem: string): KeyObject | undefined {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? key : undefined;
  } catch {
    return undefined;
  }
}

/** 貼り付けや環境変数での書き方の違いをそろえる。末尾の改行は持たない */
export function normalizeGithubAppKey(pem: string): string {
  return pem.replaceAll("\\n", "\n").replaceAll("\r\n", "\n").trim();
}

/** 出力で伏せる形。マスカーは完全一致なので、改行の書き方ごとに登録する */
export function githubAppKeyForms(pem: string): string[] {
  const normalized = normalizeGithubAppKey(pem);
  return ["\n", "\r\n", "\\n"].map((newline) => normalized.replaceAll("\n", newline));
}

/** 中継が持つ App が、登録した内容と同じかを、鍵を送り返さずに比べるための値 */
export function githubAppFingerprint(appId: string, pem: string): string {
  return createHash("sha256").update(`${appId}\n${pem}`).digest("hex");
}
