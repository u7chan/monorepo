/**
 * ファイル変更 API と write / edit から同期の管理領域を守る。共通スキルの gate は直列化するだけなので、
 * 拒否はここで別に行う。別名 (symlink) を経由しても拾えるよう実パスで比べる。
 */
import { join, relative, resolve, sep } from "node:path";
import { SKILL_SOURCES_DIR_REL } from "../app-paths";
import { pathError } from "../errors";
import { isInsideRoot } from "../path-strings";
import { deepestExistingReal } from "./fs-path";

export const SKILL_SOURCES_PROTECTED_MESSAGE =
  "GitHub 同期の管理領域は変更できません（設定 → スキル の Sync / UnSync で操作してください）";

/** 未作成の末尾は、実在する最も深い祖先の実パスへ字句のまま継ぐ */
async function realLocation(target: string): Promise<string> {
  const anchor = await deepestExistingReal(target);
  return anchor ? join(anchor.real, relative(anchor.path, target)) : target;
}

/** `inside` は管理領域とその配下、`any` は管理領域ごと動かせる祖先も含む */
export async function touchesSkillSources(
  rootCwd: string,
  requested: string,
  mode: "inside" | "any",
): Promise<boolean> {
  const lexicalRoot = resolve(rootCwd);
  const managed = await realLocation(join(lexicalRoot, SKILL_SOURCES_DIR_REL));
  const target = await realLocation(resolve(lexicalRoot, requested || "."));
  if (isInsideRoot(managed, target, sep)) return true;
  const root = await realLocation(lexicalRoot);
  // ルート自体と外側は各 API が理由を付けて拒否するので、ここではルートより下の祖先だけを拾う
  const below = target !== root && isInsideRoot(root, target, sep);
  return mode === "any" && below && isInsideRoot(target, managed, sep);
}

export async function assertOutsideSkillSources(
  rootCwd: string,
  paths: readonly { path: string; mode: "inside" | "any" }[],
): Promise<void> {
  for (const { path, mode } of paths) {
    if (await touchesSkillSources(rootCwd, path, mode)) throw pathError(400, SKILL_SOURCES_PROTECTED_MESSAGE);
  }
}
