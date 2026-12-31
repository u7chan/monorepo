/**
 * client / BFF 同一イメージ判定用の識別子 (既定は version + 短縮 SHA、`U7AGENT_BUILD_ID` で差替可)。
 * 空文字は識別子なし扱いで client は版ずれ案内を出さない (docs/architecture.md「版の互換の範囲」)。
 */
import { readFileSync } from "node:fs";

export function serverBuildId(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.U7AGENT_BUILD_ID?.trim();
  if (explicit) return explicit;
  // 版は client のビルドも同じ package.json から読む (片方だけ書き写すと、版が進んだ側だけが黙って変わる)
  const version = packageVersion();
  const commit = (env.COMMIT_HASH ?? "").trim();
  if (version && commit) return `${version}+${commit}`;
  return version || commit;
}

function packageVersion(): string {
  try {
    const json = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    return typeof json.version === "string" ? json.version.trim() : "";
  } catch {
    return "";
  }
}
