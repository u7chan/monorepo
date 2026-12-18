/**
 * 履歴に残る `/skill:` の展開結果の分解。形式の正はサーバーで、SDK の `parseSkillBlock` と互換の形に
 * する。ここは表示 (バブルを畳む) と送信エコーの照合だけを担う。
 */

export interface SkillBlock {
  name: string;
  /** read と同じ場所。ファイル / 組み込み / カタログとも絶対パス (仮想パスを含む) */
  location: string;
  /** スキル本文 (frontmatter 抜き)。「References are relative to …」の 1 行は含めない */
  content: string;
  /** ブロックの後ろに続くユーザーの引数 */
  userMessage?: string;
}

export interface SplitSkillBlocks {
  blocks: SkillBlock[];
  userMessage?: string;
}

/**
 * SDK の `parseSkillBlock` と同じ形に加え、カタログスキル (baseDir が無い) の
 * 「References are relative to …」行が無い形も受ける。ブロックは空行で区切って並ぶ。
 */
const SKILL_BLOCK_PATTERN =
  /^<skill name="([^"]+)" location="([^"]+)">\n(?:References are relative to [^\n]+\.\n\n)?([\s\S]*?)\n<\/skill>(?:\n\n|$)/;

/** 生の先頭 `/skill:` の並び。サーバーの parseSkillCommands と同じ区切り規則 */
const RAW_SKILL_COMMAND = /^\/skill:(\S+)/;
const RAW_SKILL_SPACE = /^\s+/;

/** 生の `/skill:` の並びを 1 スペース区切りへ揃える。先頭がコマンドでなければ null */
function normalizeRawSkillCommands(text: string): string | null {
  const names: string[] = [];
  let rest = text;
  while (true) {
    const token = RAW_SKILL_COMMAND.exec(rest);
    if (!token) break;
    names.push(token[1] as string);
    rest = rest.slice(token[0].length);
    const space = RAW_SKILL_SPACE.exec(rest);
    if (!space) break;
    rest = rest.slice(space[0].length);
    if (!rest.startsWith("/skill:")) break;
  }
  if (names.length === 0) return null;
  const commands = names.map((name) => `/skill:${name}`);
  const args = rest.trim();
  return args ? [...commands, args].join(" ") : commands.join(" ");
}

/** 先頭に並ぶスキルブロックをすべて分解する。先頭がブロックでなければ null */
export function splitSkillBlocks(text: string): SplitSkillBlocks | null {
  const blocks: SkillBlock[] = [];
  let rest = text;
  while (true) {
    const match = rest.match(SKILL_BLOCK_PATTERN);
    if (!match) break;
    blocks.push({ name: match[1] as string, location: match[2] as string, content: match[3] as string });
    rest = rest.slice(match[0].length);
  }
  if (blocks.length === 0) return null;
  const userMessage = rest.trim();
  return userMessage ? { blocks, userMessage } : { blocks };
}

/** 先頭のスキルブロックだけを返す。複数ある場合も 1 つ目に後ろの本文を添える */
export function splitSkillBlock(text: string): SkillBlock | null {
  const split = splitSkillBlocks(text);
  if (!split) return null;
  const first = split.blocks[0] as SkillBlock;
  return split.userMessage ? { ...first, userMessage: split.userMessage } : first;
}

/**
 * 送信エコーの照合用の正規形。展開済みブロックと生の `/skill:` の並びを `/skill:name ... 引数` に戻し、
 * 素のローカルエコーと展開後の `run_start` を突き合わせる。
 */
export function skillCommandForm(text: string): string {
  const split = splitSkillBlocks(text);
  if (!split) return normalizeRawSkillCommands(text) ?? text;
  const commands = split.blocks.map((block) => `/skill:${block.name}`);
  if (split.userMessage) commands.push(split.userMessage);
  return commands.join(" ");
}
