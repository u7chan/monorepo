/**
 * サンドボックスのパス検証と、作業ディレクトリの前提。ルート境界の規則 (symlink を辿った実パスで判定する、
 * 要求パスの `..` を字句的に畳まない、書き込み許可 root を毎回引き直す) をここ 1 箇所に集める。
 * service.ts と SDK に依存しない。
 */
import { realpath as realpathCallback } from "node:fs";
import { lstat, mkdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { COMMON_SKILLS_DIR, COMMON_SKILLS_SEGMENTS } from "../app-paths";
import { messageFor, pathError } from "../errors";
import { isInsideRoot } from "../path-strings";

/**
 * カーネルと同じ解決順 (symlink を辿ってから `..` を適用する) で実パスを返す。
 * 解決前に `..` を path.resolve で字句的に畳んではならない (例: root/linkOutside -> outside/nested で
 * root/linkOutside/.. は outside)。非 native の fs.realpath / fs.realpathSync も同じ字句畳みをするため native を使う。
 */
export function realpathNative(target: string): Promise<string> {
  return new Promise((resolvePath, rejectPath) => {
    realpathCallback.native(target, (error, resolved) => {
      if (error) rejectPath(error);
      else resolvePath(resolved);
    });
  });
}

/** 要求パスを字句正規化せずに root へ連結する (`..` の適用は realpath に任せる)。 */
export function joinRequestPath(root: string, requested: string): string {
  if (!requested) return root;
  return isAbsolute(requested) ? requested : `${root}${sep}${requested}`;
}

/** root 相対の正規化パス。区切りは常に "/" (root は ".")。 */
export function relativeToRoot(root: string, target: string): string {
  const rel = relative(root, target);
  if (!rel) return ".";
  return sep === "/" ? rel : rel.split(sep).join("/");
}

/** 実在する最も深い祖先 (自身を含む)。root 配下の要求では必ず root 以前で止まる。 */ async function deepestExistingPath(
  target: string,
): Promise<string> {
  let current = target;
  for (;;) {
    const exists = await stat(current)
      .then(() => true)
      .catch(() => false);
    if (exists) return current;
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

/** 実在する最も深い祖先 (自身を含む) とその実パス。壊れた symlink では解決できないので undefined にする。 */
export async function deepestExistingReal(target: string): Promise<{ path: string; real: string } | undefined> {
  let current = target;
  for (;;) {
    const stats = await lstat(current).catch(() => undefined);
    if (stats) {
      const real = await realpathNative(current).catch(() => undefined);
      return real ? { path: current, real } : undefined;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * root 相対のディレクトリを mkdir -p 相当で作る。既存ディレクトリは成功扱い。
 * 作成前に既存の最も深い祖先を realpath で検証し、root 外を指す symlink を経由した作成を防ぐ。
 */
export async function createWorkspaceDirectory(rootCwd: string, requested: string): Promise<string> {
  const root = await realpathNative(rootCwd).catch((error: unknown) => {
    throw pathError(500, `Cannot resolve the sandbox workspace: ${messageFor(error)}`);
  });

  let candidate: string;
  try {
    candidate = resolve(root, requested || ".");
  } catch {
    throw pathError(400, `Invalid path: ${requested}`);
  }
  if (!isInsideRoot(root, candidate, sep)) throw pathError(400, `Path outside the workspace: ${candidate}`);

  const ancestor = await deepestExistingPath(candidate);
  const realAncestor = await realpathNative(ancestor).catch((error: unknown) => {
    throw pathError(400, `Cannot resolve path: ${messageFor(error)}`);
  });
  if (!isInsideRoot(root, realAncestor, sep)) throw pathError(400, `Path outside the workspace: ${realAncestor}`);

  await mkdir(candidate, { recursive: true }).catch((error: unknown) => {
    throw pathError(400, `Cannot create directory: ${messageFor(error)}`);
  });

  // 作成後に実パスで再検証する (途中の symlink が root 外を指していた場合を取り逃さない)
  const target = await realpathNative(candidate).catch((error: unknown) => {
    throw pathError(400, `Cannot resolve path: ${messageFor(error)}`);
  });
  if (!isInsideRoot(root, target, sep)) throw pathError(400, `Path outside the workspace: ${target}`);
  const targetStat = await stat(target).catch(() => undefined);
  if (!targetStat?.isDirectory()) throw pathError(400, `Not a directory: ${candidate}`);
  return relativeToRoot(root, target);
}

/** 要求が既に中断されているなら変更前に拒否する (開始した IO を中断では止めない) */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw pathError(400, "要求は中止されました");
}

/** 共通スキルの変更対象。lexical は要求どおりの絶対パス、real は実在したときの実パス */
export interface CommonSkillTarget {
  relativePath: string;
  lexical: string;
  real: string | undefined;
  realRoot: string;
  realSkillsDir: string | undefined;
}

/**
 * 共通スキルの SKILL.md (root 相対) を検証して解決する。workspace root 内であることに加え、root 相対の形
 * (`.agents/skills/<name>/SKILL.md`) と、最寄りの実在祖先の実パスの両方で共通スキル置き場の内側であることを
 * 要求する。置き場そのもの (`<skills>/SKILL.md`) は専用フォルダを特定できないので扱わない。
 */
export async function resolveCommonSkillTarget(input: {
  rootCwd: string;
  requested: string;
  /** 実在しない対象を 404 にする (作成のときだけ false) */
  mustExist: boolean;
}): Promise<CommonSkillTarget> {
  const { requested } = input;
  const segments = requested.split("/");
  if (!requested || requested.includes("\\") || requested.startsWith("/") || /^[A-Za-z]:/.test(requested)) {
    throw pathError(400, `Invalid skill path: ${requested}`);
  }
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw pathError(400, `Invalid skill path: ${requested}`);
  }
  if (!COMMON_SKILLS_SEGMENTS.every((segment, index) => segments[index] === segment)) {
    throw pathError(400, `Not a common skill path: ${requested}`);
  }
  // SDK は hidden のディレクトリを辿らないので、発見され得ないパスは変更対象にしない
  if (segments.slice(COMMON_SKILLS_SEGMENTS.length).some((segment) => segment.startsWith("."))) {
    throw pathError(400, `Hidden directories are not skill folders: ${requested}`);
  }
  // `<skills>/<name>/SKILL.md` より浅い配置は、専用フォルダを安全に特定できないため変更しない
  if (segments.length < COMMON_SKILLS_SEGMENTS.length + 2 || segments[segments.length - 1] !== "SKILL.md") {
    throw pathError(400, `Cannot identify the skill folder of: ${requested}`);
  }
  const lexicalRoot = resolve(input.rootCwd);
  const lexical = join(lexicalRoot, ...segments);
  if (!isInsideRoot(lexicalRoot, lexical, sep)) throw pathError(400, `Path outside the workspace: ${lexical}`);
  const realRoot = await realpathNative(lexicalRoot).catch((error: unknown) => {
    throw pathError(500, `Cannot resolve the sandbox workspace: ${messageFor(error)}`);
  });
  const realSkillsDir = await realpathNative(join(lexicalRoot, COMMON_SKILLS_DIR)).catch(() => undefined);
  const real = await realpathNative(lexical).catch(() => undefined);
  if (realSkillsDir === undefined) {
    if (input.mustExist) throw pathError(404, `Path not found: ${lexical}`);
    // 置き場がこれから作られるときは、最寄りの実在祖先が root 内であることだけを要求する
    const anchor = await deepestExistingReal(lexical);
    if (!anchor || !isInsideRoot(realRoot, anchor.real, sep)) {
      throw pathError(400, `Path outside the workspace: ${lexical}`);
    }
    return { relativePath: requested, lexical, real, realRoot, realSkillsDir };
  }
  if (!isInsideRoot(realRoot, realSkillsDir, sep)) {
    throw pathError(400, `Common skills directory resolves outside the workspace: ${COMMON_SKILLS_DIR}`);
  }
  if (real !== undefined) {
    if (!isInsideRoot(realSkillsDir, real, sep)) throw pathError(400, `Not a common skill path: ${requested}`);
  } else {
    if (input.mustExist) throw pathError(404, `Path not found: ${lexical}`);
    const anchor = await deepestExistingReal(lexical);
    if (!anchor || !isInsideRoot(realSkillsDir, anchor.real, sep)) {
      throw pathError(400, `Not a common skill path: ${requested}`);
    }
  }
  return { relativePath: requested, lexical, real, realRoot, realSkillsDir };
}

/**
 * SDK の `loadSkillsFromDir` の結果のうち、判定に使う部分だけ。この module は SDK を import しない
 * (依存を node 標準と 2 つのアプリ module に閉じる) ので、形だけで受ける。
 */
export interface SkillScanResult {
  skills: readonly { name: string }[];
  diagnostics: readonly { message: string }[];
}

/** SDK の走査結果を、スキルとして読めない / 診断があるときの理由にする (読めれば undefined) */
export function skillScanFailure(scanned: SkillScanResult): string | undefined {
  if (scanned.skills.length !== 1 || !scanned.skills[0]) {
    const detail = scanned.diagnostics.map((item) => item.message).join(" / ");
    return `スキルとして読み込めません${detail ? `: ${detail}` : ""}`;
  }
  if (scanned.diagnostics.length > 0) return scanned.diagnostics.map((item) => item.message).join(" / ");
  return undefined;
}

/**
 * root 相対の要求パスを解決し、実在するディレクトリで root 配下であることを検証する。
 * ツール実行の cwd と一覧の共通の入口で、`..` の適用順はカーネル (symlink → `..`) に合わせる。
 */
export async function resolveWorkspaceDirectory(
  rootCwd: string,
  requested: string,
  directory = true,
): Promise<{ root: string; target: string }> {
  // root 自体も realpath で解決し、両辺を実パスで比較する (root の symlink 経由でも判定が崩れないように)
  const root = await realpathNative(rootCwd).catch((error: unknown) => {
    throw pathError(500, `Cannot resolve the sandbox workspace: ${messageFor(error)}`);
  });

  // メッセージ表示と、実在しない要求の lexical 判定に使う字句正規化済みのパス
  let candidate: string;
  try {
    candidate = resolve(root, requested || ".");
  } catch {
    throw pathError(400, `Invalid path: ${requested}`);
  }

  // 字句的に畳んでから realpath へ渡すと `..` が symlink より先に適用され、カーネルの解決順とずれる。
  // 生の要求パスを native realpath (realpath(3)) に渡し、symlink を辿ってから `..` を解決させる。
  const target = await realpathNative(joinRequestPath(root, requested)).catch((error: unknown) => {
    // 解決できない = 実在しない (か解決不能) なので、lexical な位置で判定する。
    // root 外の未作成パスを 404 にすると「root 外は 400」の入力検証が抜ける。
    if (!isInsideRoot(root, candidate, sep)) throw pathError(400, `Path outside the workspace: ${candidate}`);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw pathError(404, `Path not found: ${candidate}`);
    throw pathError(400, `Cannot resolve path: ${messageFor(error)}`);
  });
  if (!isInsideRoot(root, target, sep)) throw pathError(400, `Path outside the workspace: ${target}`);

  const targetStat = await stat(target).catch(() => undefined);
  if (!targetStat) throw pathError(404, `Path not found: ${candidate}`);
  if (directory && !targetStat.isDirectory()) throw pathError(400, `Not a directory: ${candidate}`);
  if (!directory && !targetStat.isFile()) throw pathError(400, `Not a regular file: ${candidate}`);
  return { root, target };
}

/**
 * root 相対パスを字句のまま検証してセグメントへ分ける。`..` を畳むと symlink より先に適用され、
 * 検査したパスと実際に辿るパスがずれるため、`.` / `..` / 空セグメント / 絶対パス / 区切り違いは断る。
 */
function strictRelativeSegments(requested: string): string[] {
  if (!requested || requested.includes("\\") || requested.startsWith("/") || /^[A-Za-z]:/.test(requested)) {
    throw pathError(400, `Invalid path: ${requested}`);
  }
  const segments = requested.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw pathError(400, `Invalid path: ${requested}`);
  }
  return segments;
}

/**
 * root 配下の親ディレクトリ (最終要素を除く) に symlink が 1 つでもあれば 400 にする。
 * 通常の解決は親の symlink を root 内に限って辿る契約だが、`.u7agent` 配下は差し替えられるとプロジェクトの
 * 実ディレクトリへ削除・ダウンロードが波及するため、呼び出し側 (BFF) が指定したときだけ厳格にする。
 * 実在しない祖先はここでは断らず、後続の解決が 404 を返す。
 */
async function assertNoSymlinkParents(rootCwd: string, segments: readonly string[]): Promise<void> {
  let current = resolve(rootCwd);
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const stats = await lstat(current).catch(() => undefined);
    if (!stats) return;
    if (stats.isSymbolicLink()) {
      throw pathError(400, `Symbolic links are not allowed in parent directories: ${segments.join("/")}`);
    }
  }
}

export function workspaceEntryName(requested: string): string | undefined {
  const name = basename(requested);
  if (!requested || requested.endsWith("/") || name === "." || name === "..") return undefined;
  return name;
}

export interface ResolveWorkspaceEntryOptions {
  /** 親セグメントの symlink を 1 つでも辿るなら 400 にする (既定は root 内に限って辿る) */
  noFollowParents?: boolean;
}

/**
 * まだ存在しないエントリの親ディレクトリと名前を解決する。`noFollowParents` は親の symlink と
 * 非正規化パスを拒否する (作成・コピー先の差し替えを防ぐ)。
 */
export async function resolveWorkspaceEntryParent(
  rootCwd: string,
  requested: string,
  options: ResolveWorkspaceEntryOptions = {},
): Promise<{
  root: string;
  parent: { root: string; target: string };
  name: string;
  target: string;
}> {
  const name = workspaceEntryName(requested);
  if (name === undefined) throw pathError(400, `Not a file or directory: ${requested}`);
  const strictSegments = options.noFollowParents ? strictRelativeSegments(requested) : undefined;
  if (strictSegments) await assertNoSymlinkParents(rootCwd, strictSegments);
  const parent = await resolveWorkspaceDirectory(rootCwd, dirname(requested));
  if (strictSegments) {
    const expected = strictSegments.slice(0, -1).join("/") || ".";
    if (relativeToRoot(parent.root, parent.target) !== expected) {
      throw pathError(400, `Symbolic links are not allowed in parent directories: ${requested}`);
    }
  }
  return { root: parent.root, parent, name, target: join(parent.target, name) };
}

export async function resolveWorkspaceEntry(
  rootCwd: string,
  requested: string,
  name: string,
  allowedKind: "regular file" | "directory" | "file or directory",
  symlinkError: string,
  options: ResolveWorkspaceEntryOptions = {},
) {
  const strictSegments = options.noFollowParents ? strictRelativeSegments(requested) : undefined;
  if (strictSegments) await assertNoSymlinkParents(rootCwd, strictSegments);
  // 親は一覧と同じ解決を通す。字句正規化してしまうと `..` が symlink より先に適用される。
  const parent = await resolveWorkspaceDirectory(rootCwd, dirname(requested));
  if (strictSegments) {
    // 検査から解決までの間に親が差し替えられても、実パスが要求どおりの位置でなければ辿らない
    const expected = strictSegments.slice(0, -1).join("/") || ".";
    if (relativeToRoot(parent.root, parent.target) !== expected) {
      throw pathError(400, `Symbolic links are not allowed in parent directories: ${requested}`);
    }
  }
  const target = join(parent.target, name);

  // 最終要素を realpath で辿ると、リンク先を削除・移動・配信の対象にしてしまう。
  const targetStat = await lstat(target).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw pathError(404, `Path not found: ${target}`);
    throw pathError(400, `Cannot resolve path: ${messageFor(error)}`);
  });
  if (targetStat.isSymbolicLink()) throw pathError(400, `${symlinkError}: ${target}`);
  const kind = targetStat.isFile() ? "regular file" : targetStat.isDirectory() ? "directory" : undefined;
  if (!kind || (allowedKind !== "file or directory" && kind !== allowedKind)) {
    throw pathError(400, `Not a ${allowedKind}: ${target}`);
  }
  return { parent, target, targetStat, kind };
}
