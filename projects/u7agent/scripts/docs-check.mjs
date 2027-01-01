/**
 * docs の機械的な腐りを止める。方針は AGENTS.md「docs」節を参照。
 *
 * 検査する:
 *  - 相対リンクの参照先ファイルが存在する
 *  - リンクの #anchor が参照先の見出しに存在する
 *  - 本文中の `client/src/...` などのパスが実在する
 *  - ソースのコメントにある `docs/xxx.md#anchor` の参照先が実在する
 *  - 見出しに UI の階層 (`設定 → 通知`) を書かない (見出しがアンカーの正のため)
 *  - 各 doc の冒頭に正となるコードのパスか関連 doc のリンクがある
 *  - 散文の境界を決められない構文 (引用 / HTML ブロック) を使っていない
 *  - フロントエンドの docs が行数予算に収まっている
 *
 * 検査しない: 文が「振る舞いが変わらない変更で書き換えが要る」内容かどうか (review で判断する)。
 *
 * project root の外を指すリンク (`../../AGENTS.md` のようなモノレポ全体への参照) は、CI が
 * project 単位のビルドコンテキストでこの script を走らせるため解決できない。件数を出して未検査にする。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  linkPattern,
  proseOf,
  unsupportedBlocks,
  withoutCode,
  withoutInlineCode,
} from "./docs-text.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * フロントエンドの docs は実装の写像へ戻りやすい。実測値を起点にした ratchet で、
 * 増やすときは必ずこの数字も変える (= diff に出るので review で見える)。
 */
const DOC_LINE_BUDGET = {
  // 900px の境界とツール欄の注記で増えた分 (スキル欄とツール欄の規則が揃うまで)。
  // エージェントの並べ替えの契約 (グリップ・終了経路・自動スクロールの対象) で +4
  // 入力欄の拡大の契約 (top layer・畳む契機・受け口) で +11
  // 入力欄の主ボタン (送信と停止の入れ替え・控えの停止・送信直後の保留) で +11
  // 音声入力の操作が主スロットを占有する例外で +1
  // 全スペース横断の実行状況 (入口・行・経過時間・120 分の終了・取得失敗・レスポンシブ) で +11
  // (レイアウト切替の重複した 2 行を 1 行に整理した分を差し引いてある)
  // 実行状況の上部のサービス行と行の操作 (リンクとの境界・起動の失敗の置き場) で +2
  // 会話の分岐 (行メニュー・ダイアログ・分岐元 / 分岐先のリンク・一覧行の印) で +2
  // 入力上限 (prompt の maxLength とサーバーの数え方の差、会話タイトルを除く理由) で +1
  // 設定 → バックアップの面構成 (3 つの面・プレビュー兼確認・削除チェック・全削除の置き方) で +10
  // ダイアログの型 (確認 / 作業面 / 閲覧)・X とキャンセルの意味・段階ごとの出口・注記の位置・初期焦点で +9
  // 会話履歴のクリア (行メニュー・確認・チップの解除) で +1
  // 中央モーダルの閉じる要求の 1 経路 (退場の完了と unmount を同じ描画にする) と、
  // 2 回目の Escape を止められない仕様への合流規則で +2
  // 版ずれの案内の置き場 (チャット上部の帯・診断行と混ぜない) で +3
  // 入力欄の / 補完 (焦点を動かさない理由・実行と挿入の分け方・文章として送る逃げ道) で +9
  "docs/ui-layout.md": 293,
  // 全スペースの一覧 (取得状態の所有・破棄した応答の扱い) と `/activity` の URL 契約で +10
  // 実行状況のサービス状態のポーリングと `serveCommand` の出どころで +1
  // 履歴クリアの同期 (historyGeneration の変化で旧バブルを捨てる) で +1
  // 版ずれの案内 (識別子・比べる 1 か所・出さない条件・再読み込みだけ) で +11
  // 診断の対象を全スペースから選ぶ (現在のスペースを切り替えない) で +1
  "docs/frontend.md": 151,
};

/**
 * 検査対象。builtin-skills 配下は配布物の同梱 docs で、この規約の対象外。
 */
const scanTargets = [join(root, "AGENTS.md"), join(root, "README.md"), join(root, "docs")];

/**
 * ソースのコメントから docs を指す参照 (`docs/xxx.md#anchor`)。プロジェクト root 相対で書く。
 * ここを検査しないと、docs の見出しを変えても誰も気付かない (実際に 1 件死んでいた)。
 */
const sourceTargets = ["client/src", "client/test", "server/src", "server/test"];
const sourceDocRef = /docs\/([\w-]+\.md)#([\p{L}\p{N}\p{M}\-_]+)/gu;

/** docs が言及してよい実ファイルの置き場。 */
const pathPrefixes = ["client/", "server/", "docs/"];

/** パスとして扱わないもの (拡張子を持つが実在しない生成物や例示)。 */
const pathAllowlist = new Set(["client/dist/index.html"]);

const pathPattern = new RegExp(
  `^(?:${pathPrefixes.map((p) => p.replace("/", "\\/")).join("|")})[\\w./@-]+\\.(?:tsx?|jsx?|mjs|json|css|md|html|ya?ml)$`,
);

const errors = [];
let skippedOutOfRoot = 0;

function collectMarkdown(target) {
  if (!existsSync(target)) return [];
  if (statSync(target).isFile()) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const child = join(target, entry.name);
    if (entry.isDirectory()) return collectMarkdown(child);
    return entry.name.endsWith(".md") ? [child] : [];
  });
}

/** GitHub の見出しアンカー。記号を落として空白を hyphen にし、日本語はそのまま残す。同名の見出しは GitHub と同じく `-1` の連番を付ける。 */
function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\p{M}\-_ ]/gu, "")
    .replace(/ /g, "-");
}

function headingsOf(file) {
  const slugs = new Set();
  const seen = new Map();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (!match) continue;
    const base = slugify(match[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  }
  return slugs;
}

const headingCache = new Map();
function hasHeading(file, anchor) {
  if (!headingCache.has(file)) headingCache.set(file, headingsOf(file));
  return headingCache.get(file).has(anchor);
}

/** 冒頭の段落にある「正となるコード」のパス。日付と調査範囲を持つ surveys は、読むかを決める材料が冒頭の日付と対象なので別扱いにする。 */
const introTarget = /`(?:client|server)\//;

/**
 * 冒頭の段落は、読むかを決める数行。リンクとパスの判定は、本文の検査と同じ規則を使う
 * (ここで別の正規表現を持つと、title や angle 形式のリンクが片方だけ通る)。
 */
function checkIntro(file) {
  const shown = relative(root, file);
  if (!shown.startsWith("docs/") || shown.startsWith("docs/surveys/")) return;
  // 本文の検査と同じ境界にする（フェンスとインデントコードを落としてから見る）
  const lines = withoutCode(readFileSync(file, "utf8")).split("\n");
  // 最初の節見出し (レベル 2 以上) までを冒頭とする
  const headingAt = lines.findIndex((line) => /^#{2,6} /.test(line));
  const body = headingAt === -1 ? lines : lines.slice(0, headingAt);
  // 先頭の空行を挟んだ title も落とす (空行の有無で判定が変わらないようにする)
  const titleAt = body.findIndex((line) => line.trim() !== "");
  if (titleAt !== -1 && body[titleAt].startsWith("# ")) body.splice(titleAt, 1);
  const intro = body.join("\n").trim();
  if (intro === "") {
    errors.push(`${shown}: 冒頭の段落がない (何か / 正となるコード / 関連 doc)`);
    return;
  }
  // 参照の判定は、対応の決まるコード span だけを外した本文で行う。コード span 内の記法を
  // 参照として数えると、その参照先は本文のリンク検査が（コード span を外すため）検証しない。
  const prose = withoutInlineCode(intro);
  const hasDocLink = [...prose.matchAll(linkPattern)].some(([, raw]) => {
    const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
    return target.split("#")[0].endsWith(".md");
  });
  if (!introTarget.test(intro) && !hasDocLink) {
    errors.push(`${shown}: 冒頭に正となるコードのパスか関連 doc のリンクがない`);
  }
}

/** 散文の境界を決められない構文の言い換え。代替を書いて、使う人が次の手を選べるようにする。 */
const UNSUPPORTED_LABEL = {
  quote: "引用 (`>`) は使わない (段落を箇条書きか見出しで分ける)",
  html: "HTML ブロック (`<div>` など) は使わない (Markdown で書く)",
};

function checkFile(file) {
  const text = readFileSync(file, "utf8");
  const shown = relative(root, file);

  checkIntro(file);

  for (const { line, syntax } of unsupportedBlocks(text)) {
    errors.push(`${shown}: ${line} 行目: ${UNSUPPORTED_LABEL[syntax]}`);
  }

  for (const [, raw] of proseOf(text).matchAll(linkPattern)) {
    const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) continue;
    const [path, anchor] = target.split("#");
    const resolved = path === "" ? file : resolve(dirname(file), path);
    if (path !== "" && (relative(root, resolved).startsWith("..") || !existsSync(resolved))) {
      if (path !== "" && relative(root, resolved).startsWith("..")) {
        skippedOutOfRoot += 1;
      } else {
        errors.push(`${shown}: リンク先がない → ${target}`);
      }
      continue;
    }
    if (anchor && resolved.endsWith(".md") && !hasHeading(resolved, anchor)) {
      errors.push(`${shown}: 見出しがない → ${target}`);
    }
  }

  for (const [, token] of text.matchAll(/`([^`\n]+)`/g)) {
    if (!pathPattern.test(token) || pathAllowlist.has(token)) continue;
    if (!existsSync(join(root, token))) errors.push(`${shown}: パスがない → ${token}`);
  }

  // 見出しはアンカーとして外部から参照される。UI の階層を書くと、階層が変わるたびにリンクが死ぬ。
  // 見出しの中の単一のコード span は見出しの一部なので、コードブロックと複数行のコード span だけを外して判定する
  for (const [, heading] of withoutCode(text).matchAll(/^#{1,6}[ \t]+(.*)$/gm)) {
    if (heading.includes("→")) errors.push(`${shown}: 見出しに「→」を書かない → ${heading}`);
  }

  const budget = DOC_LINE_BUDGET[shown];
  if (budget !== undefined) {
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (lines > budget) {
      errors.push(`${shown}: 行数 ${lines} が予算 ${budget} を超えている (予算を上げるなら diff に出す)`);
    }
  }
}

function collectSources(target) {
  if (!existsSync(target)) return [];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const child = join(target, entry.name);
    if (entry.isDirectory()) return collectSources(child);
    return /\.(?:tsx?|mjs)$/.test(entry.name) ? [child] : [];
  });
}

function checkSource(file) {
  const shown = relative(root, file);
  for (const [, doc, anchor] of readFileSync(file, "utf8").matchAll(sourceDocRef)) {
    const resolved = join(root, "docs", doc);
    if (!existsSync(resolved)) {
      errors.push(`${shown}: docs の参照先がない → docs/${doc}`);
    } else if (!hasHeading(resolved, anchor)) {
      errors.push(`${shown}: docs の見出しがない → docs/${doc}#${anchor}`);
    }
  }
}

for (const target of scanTargets) {
  for (const file of collectMarkdown(target)) checkFile(file);
}
for (const target of sourceTargets) {
  for (const file of collectSources(join(root, target))) checkSource(file);
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  console.error(`\ndocs check: ${errors.length} 件`);
  process.exit(1);
}
console.log(`docs check: ok${skippedOutOfRoot > 0 ? ` (project 外への参照 ${skippedOutOfRoot} 件は未検査)` : ""}`);
