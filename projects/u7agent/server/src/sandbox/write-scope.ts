import { resolve, sep } from "node:path";
import { isInsideRoot } from "../path-strings";
import { deepestExistingReal, realpathNative } from "./fs-path";

/**
 * `write` / `edit` の書込許可範囲 (実行 cwd の realpath・要求 cwd の lexical 形・共通スキル置き場の 3 つ)。
 * bash 側の強制は Landlock が担い、ここはモデルの取り違えを防ぐ。
 */
export interface WriteScope {
  cwd: string;
  lexicalCwd: string;
  skillsDir: string;
}

/**
 * 実パスで見た許可 root。`lexical` は root が未作成のときだけ入り、候補が lexical にも収まることを要求する
 * (未作成 root の最寄りの実在祖先は他の root と同じディレクトリになり得るため)。
 */
interface WriteRoot {
  real: string;
  lexical: string | undefined;
}

async function resolveWriteRoots(scope: WriteScope): Promise<WriteRoot[]> {
  const roots: WriteRoot[] = [];
  for (const lexical of [scope.cwd, scope.lexicalCwd, scope.skillsDir]) {
    const anchor = await deepestExistingReal(lexical);
    if (!anchor) continue;
    roots.push({ real: anchor.real, lexical: anchor.path === lexical ? undefined : lexical });
  }
  return roots;
}

/**
 * 実在なら realpath、未作成なら最寄り実在祖先の realpath で許可 root と比較する (壊れた symlink は拒否、root 内 symlink は許可)。
 * root が後から symlink 化された際に誤認しないよう、許可 root はキャッシュせず毎回解決し直す。
 */
export async function isWritablePath(candidate: string, scope: WriteScope): Promise<boolean> {
  const target = resolve(candidate);
  const roots = await resolveWriteRoots(scope);
  // 未作成 root の `real` は最寄りの実在祖先なので、lexical の収まりも一緒に見る
  const inside = (real: string): boolean =>
    roots.some(
      (root) =>
        isInsideRoot(root.real, real, sep) && (root.lexical === undefined || isInsideRoot(root.lexical, target, sep)),
    );
  const real = await realpathNative(target).catch(() => undefined);
  if (real !== undefined) return inside(real);
  const anchor = await deepestExistingReal(target);
  if (!anchor) return false;
  return inside(anchor.real);
}

/**
 * 拒否文言 (SDK の `edit` が `Error code: …` へ置換して文言が消えるため `code` は付けない)。
 * `write` は先に親を mkdir してファイル名が届かないため、例は候補パスから作らない。
 */
export function writeScopeError(candidate: string, cwd: string, skillsDir: string): Error {
  return new Error(
    `Cannot write or edit outside the session working directory: ${resolve(candidate)}. ` +
      `Allowed locations are ${cwd} (working directory) and ${skillsDir} (common skills). ` +
      "Retry with a path relative to the working directory (for example, `cafe.html`).",
  );
}
