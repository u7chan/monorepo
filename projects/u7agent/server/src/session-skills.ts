/**
 * セッションで使えるスキルの一覧と `/skill:` の展開。SDK の `_expandSkillCommand` は BFF プロセスの
 * `readFileSync` で本文を読むため、Docker (BFF に作業領域が無い) ではファイル / 組み込みの
 * どちらも展開できない。そこで**アプリ側**で本文を取り直してから `prompt()` へ渡す。
 *
 * 一覧と展開は同じ解決 (project > user > builtin) を共有する。名前だけで選ぶため、
 * 同名の下位スコープは展開対象にならず、一覧では shadowed / shadowedBy として見せる。
 * 本文の取得元はスコープごとに違う (ファイル = サンドボックスの preview、組み込み = registry)。
 * スキルの現行定義はファイルと組み込みだけであり、本文は送信時点のものを読む。
 */
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { dirname } from "node:path";
import { builtinSkillByName, builtinSkillEntries } from "./builtin-skills";
import {
  composeFileSkills,
  discoverSessionFileSkills,
  projectSkillsDir,
  type ComposedFileSkills,
  type SkillScanClient,
} from "./file-skills";
import { httpError, messageFor } from "./http";
import { SandboxRequestError, type SandboxToolClient } from "./sandbox/client";
import type { SessionSkillInfo } from "./schema";

/** `/skill:` の接頭辞。SDK の `_expandSkillCommand` と同じ */
export const SKILL_COMMAND_PREFIX = "/skill:";

/** 先頭のスキルコマンド 1 つ。名前は空白まで */
const SKILL_COMMAND_TOKEN = /^\/skill:(\S+)/;
const SKILL_COMMAND_SPACE = /^\s+/;

/** 1 つのメッセージで指定できるスキルの最大件数。本文を読む前に拒否する */
export const MAX_SKILL_COMMANDS_PER_MESSAGE = 16;
/** 展開後の最大文字数。単一スキルの最大 (2 MiB バイト) とヘッダーが収まる余裕を取る */
export const MAX_EXPANDED_SKILL_CHARS = 4 * 1024 * 1024;

export interface ParsedSkillCommands {
  /** 先頭から連続して並ぶスキル名 (構文上の並び。解決できるかは展開側が決める) */
  names: string[];
  /** スキルコマンドの後ろに続く本文 (未知のスキルコマンドを含む) */
  args: string;
}

/** スキルの解決に必要なサンドボックスの操作だけ。workspace client でも tool client でも受けられる */
export type SessionSkillsSandbox = SkillScanClient & Pick<SandboxToolClient, "previewFile">;

export interface SessionSkillsInput {
  rootCwd: string;
  /** セッションの作業ディレクトリ (root 相対)。プロジェクトスキルの起点 */
  relativeCwd: string;
  /** サンドボックス未設定のときは undefined。ファイルスキルを落として組み込みだけで解決する */
  client?: SessionSkillsSandbox | undefined;
  /**
   * 共通スキルの許可リスト (エージェント定義の `commonSkillNames`)。undefined = 全可視、`[]` = すべて OFF。
   * 一覧と `/skill:` の展開で同じ値を渡す (片方だけだと「ピッカーに残るのに発動しない」になる)。
   */
  commonSkillNames?: readonly string[] | undefined;
  /**
   * 組み込みスキルの許可リスト (エージェント定義の `builtinSkillNames`)。undefined = 全部 ON、`[]` = すべて OFF。
   * commonSkillNames と同じく、一覧と `/skill:` の展開で同じ値を渡す。
   */
  builtinSkillNames?: readonly string[] | undefined;
  /**
   * false なら組み込みスキルを `/skill:` とスキルボタンからのみ起動する。一覧と `/skill:` の展開で
   * 同じ値を渡す (既定 true)。ファイルスキル側とは独立
   */
  allowNaturalInvocationBuiltin?: boolean | undefined;
  /**
   * false ならファイルスキル (共通 / プロジェクト) を `/skill:` とスキルボタンからのみ起動する。
   * 組み込み側とは独立で、どちらのフラグでも `/skill:` の展開は残る
   */
  allowNaturalInvocationFile?: boolean | undefined;
  /**
   * true ならファイルスキルの発見失敗を投げる (一覧 API 用)。既定は落として組み込みだけで解決する
   * (セッション作成と `/skill:` の展開は縮退させる)。
   */
  strict?: boolean | undefined;
}

/** 本文の取得方法。一覧では使わず、展開のときにだけ解決する */
type SkillBodySource = { kind: "file"; path: string } | { kind: "builtin"; name: string };

export interface ResolvedSessionSkill {
  info: SessionSkillInfo;
  body: SkillBodySource;
}

/**
 * 先頭から連続する `/skill:<name>` を読む。名前は空白まで。2 つ目以降は空白で区切られた
 * `/skill:` だけを続きとして扱い、最初の非スキル以降を本文に残す。
 */
export function parseSkillCommands(text: string): ParsedSkillCommands | undefined {
  const names: string[] = [];
  let rest = text;
  while (true) {
    const token = SKILL_COMMAND_TOKEN.exec(rest);
    if (!token) break;
    names.push(token[1] as string);
    rest = rest.slice(token[0].length);
    const space = SKILL_COMMAND_SPACE.exec(rest);
    if (!space) break;
    rest = rest.slice(space[0].length);
    if (!rest.startsWith(SKILL_COMMAND_PREFIX)) break;
  }
  if (names.length === 0) return undefined;
  return { names, args: rest.trim() };
}

/**
 * SDK の `_expandSkillCommand` と同じ形のブロックを組み立てる。`baseDir` を渡されたときだけ
 * 「References are relative to …」を入れる (呼び出し側はファイル / 組み込みとも実体の場所を渡す)。
 */
export function formatSkillCommandBlock(input: {
  name: string;
  location: string;
  body: string;
  baseDir?: string | undefined;
}): string {
  const references = input.baseDir ? `References are relative to ${input.baseDir}.\n\n` : "";
  return `<skill name="${input.name}" location="${input.location}">\n${references}${input.body}\n</skill>`;
}

/**
 * 一覧と展開が共有する解決。ファイルスキル (project > user > builtin) を一意化する。
 * 同名の下位スコープは行としては残し、shadowed / shadowedBy を立てる。
 */
export async function resolveSessionSkills(input: SessionSkillsInput): Promise<ResolvedSessionSkill[]> {
  const composed: ComposedFileSkills = input.client
    ? await discoverSessionFileSkills(input.client, {
        rootCwd: input.rootCwd,
        relativeCwd: input.relativeCwd,
        ...(input.commonSkillNames === undefined ? {} : { commonSkillNames: input.commonSkillNames }),
        ...(input.builtinSkillNames === undefined ? {} : { builtinSkillNames: input.builtinSkillNames }),
        ...(input.allowNaturalInvocationBuiltin === undefined
          ? {}
          : { allowNaturalInvocationBuiltin: input.allowNaturalInvocationBuiltin }),
        ...(input.allowNaturalInvocationFile === undefined
          ? {}
          : { allowNaturalInvocationFile: input.allowNaturalInvocationFile }),
        ...(input.strict === undefined ? {} : { strict: input.strict }),
      })
    : // サンドボックスが無くても組み込みはワークスペースに依らず使える (一覧と展開を同じ解決に保つ)
      composeFileSkills([{ scope: "builtin", entries: builtinSkillEntries(input.rootCwd) }], input.rootCwd, {
        ...(input.builtinSkillNames === undefined ? {} : { builtinSkillNames: input.builtinSkillNames }),
        ...(input.allowNaturalInvocationBuiltin === undefined
          ? {}
          : { allowNaturalInvocationBuiltin: input.allowNaturalInvocationBuiltin }),
      });
  // 影になった組み合わせは「落ちた側のパス → 採用された側のパス」で引く
  const keptByShadowed = new Map(composed.shadowed.map((item) => [item.shadowedPath, item.keptPath]));
  // 採用された行が隠している側 (ファイル同士の重複は行として残らないので、ここで持ち回る)
  const shadowsByKept = new Map<string, string[]>();
  for (const item of composed.shadowed) {
    const list = shadowsByKept.get(item.keptPath);
    if (list) list.push(item.shadowedPath);
    else shadowsByKept.set(item.keptPath, [item.shadowedPath]);
  }

  const resolved: ResolvedSessionSkill[] = [];

  for (const row of composed.response.skills) {
    // 組み込みがファイルスキルに上書きされた場合だけ shadowed が立つ (ファイル同士の敗者は行にならない)
    const shadowedBy = row.overridden ? (keptByShadowed.get(row.path) ?? null) : null;
    const body: SkillBodySource =
      row.scope === "builtin" ? { kind: "builtin", name: row.name } : { kind: "file", path: row.path };
    const info: SessionSkillInfo = {
      name: row.name,
      description: row.description,
      scope: row.scope,
      location: row.path,
      relativePath: row.relativePath,
      disableModelInvocation: row.disableModelInvocation,
      shadowed: shadowedBy !== null,
      shadowedBy,
      // 採用された行が隠している側 (ファイル同士の重複は行として残らないので、ここで見せる)
      shadows: shadowsByKept.get(row.path) ?? [],
      ...(row.source === undefined ? {} : { source: row.source }),
    };
    resolved.push({ info, body });
  }

  return resolved;
}

/** GET /api/sessions/:id/skills の応答に載せる形 (本文の取得方法は落とす) */
export async function listSessionSkills(input: SessionSkillsInput): Promise<SessionSkillInfo[]> {
  return (await resolveSessionSkills(input)).map((item) => item.info);
}

export interface ExpandedSkillCommands {
  text: string;
  /** 展開できたスキルの数。未知のスキルに当たった時点で後ろは本文に残す */
  count: number;
}

/**
 * 送信経路で先頭に連続する `/skill:` をまとめて本文ブロックへ置換する。接頭辞なし・未知の名前で
 * 展開できなければ素通し。件数・合計文字数の上限を超えたときと本文が取れないときは送信を止める。
 */
export async function expandSkillCommands(text: string, input: SessionSkillsInput): Promise<ExpandedSkillCommands> {
  const commands = parseSkillCommands(text);
  if (!commands) return { text, count: 0 };
  if (commands.names.length > MAX_SKILL_COMMANDS_PER_MESSAGE) {
    throw httpError(400, `1 つのメッセージで指定できるスキルは ${MAX_SKILL_COMMANDS_PER_MESSAGE} 件までです`);
  }
  const resolved = await resolveSessionSkills(input);
  const skillCache = new Map<string, ResolvedSessionSkill | null>();
  const bodyCache = new Map<string, string>();
  const blocks: string[] = [];
  let rest = commands.args;
  let totalChars = 0;
  for (let index = 0; index < commands.names.length; index += 1) {
    const name = commands.names[index] as string;
    let skill = skillCache.get(name);
    if (skill === undefined) {
      skill = resolved.find((item) => item.info.name === name && !item.info.shadowed) ?? null;
      skillCache.set(name, skill);
    }
    if (!skill) {
      // 未知のスキル以降は展開せず、打った順のまま本文へ残す
      const unknown = commands.names.slice(index).map((unknownName) => `${SKILL_COMMAND_PREFIX}${unknownName}`);
      rest = [...unknown, commands.args].filter(Boolean).join(" ");
      break;
    }
    let body = bodyCache.get(name);
    if (body === undefined) {
      body = await resolveSkillBody(skill, input);
      bodyCache.set(name, body);
    }
    const block = formatSkillCommandBlock({
      name: skill.info.name,
      location: skill.info.location,
      body,
      // ファイル / 組み込みとも実体のある場所を示す (組み込みは仮想パスだが、案内の基準は同じ)
      baseDir: dirname(skill.info.location),
    });
    totalChars += block.length + (blocks.length > 0 ? 2 : 0);
    if (totalChars > MAX_EXPANDED_SKILL_CHARS) {
      throw httpError(413, `展開後のスキル本文が長すぎます（上限 ${MAX_EXPANDED_SKILL_CHARS} 文字）`);
    }
    blocks.push(block);
  }
  if (blocks.length === 0) return { text, count: 0 };
  const expanded = (rest ? [...blocks, rest] : blocks).join("\n\n");
  if (expanded.length > MAX_EXPANDED_SKILL_CHARS) {
    throw httpError(413, `展開後のスキル本文が長すぎます（上限 ${MAX_EXPANDED_SKILL_CHARS} 文字）`);
  }
  return { text: expanded, count: blocks.length };
}

/** 単一の `/skill:` を展開した本文を返す互換の入口 */
export async function expandSkillCommand(text: string, input: SessionSkillsInput): Promise<string> {
  return (await expandSkillCommands(text, input)).text;
}

/** 本文の取得。ファイルはサンドボックスの preview (frontmatter は SDK と同じく落とす) */
async function resolveSkillBody(skill: ResolvedSessionSkill, input: SessionSkillsInput): Promise<string> {
  const source = skill.body;
  if (source.kind === "builtin") {
    const builtin = builtinSkillByName(source.name);
    if (!builtin) throw httpError(500, `組み込みスキル ${source.name} が見つかりません`);
    return stripFrontmatter(builtin.body).trim();
  }
  if (!input.client) {
    throw httpError(503, `スキル "${skill.info.name}" の本文を取得できません（サンドボックスが設定されていません）`);
  }
  try {
    const preview = await input.client.previewFile(source.path);
    return stripFrontmatter(preview.text).trim();
  } catch (error) {
    throw skillBodyError(skill.info, error);
  }
}

/**
 * 本文が取れない理由を切り分けて返す。削除 (404) と「テキストとして読めない / 2 MiB 超」(400) は
 * ユーザーが直せるのでサンドボックスの文言をそのまま見せ、それ以外は 502 に寄せる。
 */
function skillBodyError(info: SessionSkillInfo, error: unknown): Error {
  if (error instanceof SandboxRequestError) {
    if (error.status === 404) {
      return httpError(
        404,
        `スキル "${info.name}" の本文が見つかりません（削除された可能性があります）: ${info.location}`,
      );
    }
    if (error.status === 400) {
      return httpError(400, `スキル "${info.name}" の本文を取得できません: ${error.message}`);
    }
    return httpError(502, `スキル "${info.name}" の本文を取得できません: ${error.message}`);
  }
  return httpError(502, `スキル "${info.name}" の本文を取得できません: ${messageFor(error)}`);
}

/** プロジェクトスキルを探索するセッションか (未所属のスクラッチと root 直下は false) */
export function hasProjectSkills(relativeCwd: string): boolean {
  return projectSkillsDir(relativeCwd) !== undefined;
}
