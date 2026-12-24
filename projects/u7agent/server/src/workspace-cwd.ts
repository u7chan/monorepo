/**
 * rootCwd 相対の作業ディレクトリの正規化と解決。生成物の保存先の変換は `workspace-path.ts` が持つ。
 */
import { isAbsolute, resolve, sep } from "node:path";
import { httpError, type HttpError } from "./errors";

function badRequest(message: string): HttpError {
  return httpError(400, message);
}

/** パス区切りは "/" へ正規化する。Windows では "\" も区切りとして扱う (脱出の見落としを防ぐ)。 */
function splitSegments(value: string): string[] {
  return value.split(sep === "/" ? "/" : /[\\/]/);
}

/**
 * rootCwd 相対パスを "/" 区切りの正規化パスにする。空文字は root 自身として許容する。
 * 絶対パスと `..` は root の外を指せるため保存・解決の前に拒否する。
 */
export function normalizeWorkspacePath(value: string): string {
  if (typeof value !== "string") throw badRequest("cwd must be a string");
  if (isAbsolute(value)) throw badRequest(`cwd must be a relative path: ${value}`);
  const segments: string[] = [];
  for (const segment of splitSegments(value)) {
    if (segment === "" || segment === ".") continue;
    // 字句的に畳まず拒否する。`a/../b` のような指定を root 内へ読み替えると、判定の根拠が曖昧になる。
    if (segment === "..") throw badRequest(`cwd must not contain "..": ${value}`);
    segments.push(segment);
  }
  return segments.join("/");
}

/**
 * rootCwd 相対の作業ディレクトリを絶対パスへ解決する。相対形も返し、
 * サンドボックス (相対を受ける) と BFF のセッション (絶対パスを要る) へ同じ指定を渡せるようにする。
 */
export function resolveWorkspaceCwd(rootCwd: string, requestedCwd: string): { relative: string; absolute: string } {
  const relative = normalizeWorkspacePath(requestedCwd);
  return { relative, absolute: relative ? resolve(rootCwd, relative) : resolve(rootCwd) };
}
