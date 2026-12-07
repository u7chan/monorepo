/**
 * GitHub のコミット ZIP から取り込むファイルを選ぶ。単一の共通ルートを剥がした相対パスで判定する。
 * 対象外の項目は展開しないので種類を問わないが、パスの逸脱は ZIP 全体の不正にする。
 */
import { pathError } from "../errors";
import { isValidEntryName } from "./protocol";
import type { ZipReadEntry } from "./zip-read";

const SKILL_FILE = "SKILL.md";
const SINGLE_SKILL_DIRS = new Set(["references", "scripts", "assets", "examples"]);
const LICENSE_FILE = /^(?:licen[cs]e|notice|copying)(?:[._-].*)?$/i;
const MANAGEMENT_FILES = new Set(["agents.md", "agents.override.md", "claude.md", "claude.local.md", "gemini.md"]);

const TYPE_MASK = 0o170000;
const TYPE_FILE = 0o100000;
const TYPE_DIRECTORY = 0o040000;
const TYPE_SYMLINK = 0o120000;

/** `segments` はスキルのフォルダからの相対パス */
export interface SkillSourceFile {
  entry: ZipReadEntry;
  segments: string[];
}

export interface SelectedSkill {
  /** リポジトリ直下のフォルダ名。ルートに `SKILL.md` がある単一スキルは undefined */
  folder: string | undefined;
  files: SkillSourceFile[];
}

function fileType(entry: ZipReadEntry): number {
  return (entry.unixMode ?? 0) & TYPE_MASK;
}

function stripCommonRoot(entries: readonly ZipReadEntry[]): SkillSourceFile[] {
  let root: string | undefined;
  const items: SkillSourceFile[] = [];
  for (const entry of entries) {
    const trimmed = entry.isDirectory ? entry.name.slice(0, -1) : entry.name;
    const segments = trimmed.split("/");
    if (entry.name.includes("\\") || segments.some((part) => part === "" || part === "." || part === "..")) {
      throw pathError(400, `ZIP に不正なパスがあります: ${entry.name}`);
    }
    const [first, ...rest] = segments;
    root ??= first;
    if (first !== root || (rest.length === 0 && !entry.isDirectory)) {
      throw pathError(400, "ZIP の構成が想定と異なります（単一の共通ルートがありません）");
    }
    if (rest.length > 0) items.push({ entry, segments: rest });
  }
  return items;
}

function isExcluded(segments: readonly string[]): boolean {
  return segments.some((part) => part.startsWith(".")) || MANAGEMENT_FILES.has(segments.at(-1)!.toLowerCase());
}

function assertExtractable(items: readonly SkillSourceFile[], label: string): void {
  const seen = new Set<string>();
  for (const { entry, segments } of items) {
    const path = `${label}${segments.join("/")}`;
    const type = fileType(entry);
    if (type === TYPE_SYMLINK) throw pathError(400, `シンボリックリンクは取り込めません: ${path}`);
    if (type !== 0 && type !== TYPE_FILE && type !== TYPE_DIRECTORY) {
      throw pathError(400, `通常ファイルではない項目は取り込めません: ${path}`);
    }
    if (!segments.every(isValidEntryName)) throw pathError(400, `取り込めない名前の項目があります: ${path}`);
    if (seen.has(path)) throw pathError(400, `ZIP に同じ項目が重複しています: ${path}`);
    seen.add(path);
  }
}

function assertSkillFile(items: readonly SkillSourceFile[], label: string): void {
  const nested = items.some(
    ({ entry, segments }) => segments[0] === SKILL_FILE && (segments.length > 1 || entry.isDirectory),
  );
  if (nested) throw pathError(400, `${label}${SKILL_FILE} が通常ファイルではありません`);
}

function inSingleSkill({ entry, segments }: SkillSourceFile): boolean {
  const top = segments[0]!;
  if (segments.length > 1) return SINGLE_SKILL_DIRS.has(top) || top === SKILL_FILE;
  if (top === SKILL_FILE) return true;
  // 標準フォルダ名の symlink は黙って落とさず、取り込めない項目として扱う
  if (SINGLE_SKILL_DIRS.has(top)) return entry.isDirectory || fileType(entry) === TYPE_SYMLINK;
  return !entry.isDirectory && LICENSE_FILE.test(top);
}

export function selectSkillSourceFiles(entries: readonly ZipReadEntry[]): SelectedSkill[] {
  const items = stripCommonRoot(entries);
  if (items.some(({ segments }) => segments[0] === SKILL_FILE)) {
    const files = items.filter((item) => !isExcluded(item.segments) && inSingleSkill(item));
    assertSkillFile(files, "");
    assertExtractable(files, "");
    return [{ folder: undefined, files }];
  }

  const folders = new Set(
    items
      .filter(({ segments }) => segments[1] === SKILL_FILE && !segments[0]!.startsWith("."))
      .map(({ segments }) => segments[0]!),
  );
  return [...folders].sort().map((folder) => {
    if (!isValidEntryName(folder)) throw pathError(400, `取り込めない名前のフォルダがあります: ${folder}`);
    const own = items.filter(({ segments }) => segments[0] === folder);
    assertExtractable(
      own.filter(({ segments }) => segments.length === 1),
      "",
    );
    const files = own
      .map(({ entry, segments }) => ({ entry, segments: segments.slice(1) }))
      .filter(({ segments }) => segments.length > 0 && !isExcluded(segments));
    assertSkillFile(files, `${folder}/`);
    assertExtractable(files, `${folder}/`);
    return { folder, files };
  });
}
