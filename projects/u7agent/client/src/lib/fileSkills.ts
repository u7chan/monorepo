/**
 * 共通スキル (`.agents/skills`) と組み込みスキルの表示用の導出。重複警告・上書き表示の文言をここ 1 箇所へ閉じ、
 * コンポーネントは結果を描画するだけにする (docs/api-catalog.md)。
 */
import { formatBytes } from "./attachments";
import { codeLineCount } from "./codeLines";
import { matchFileRef } from "./fileRef";
import { filterBySearch } from "./settingsSearch";
import type { FileSkillInfo, SandboxSkillImportPlanEntry } from "../types";

export const FILE_SKILL_GROUP_LABEL = "共通スキル";
/** スキル詳細 / スキル一覧の見出しで使う短い語。組み込みを先頭に固定するので、こちらは後に置く */
export const COMMON_SKILL_SECTION_LABEL = "共通";
export const BUILTIN_SKILL_GROUP_LABEL = "組み込みスキル";
/** 再読み込みは共通 + 組み込みを同時に取り直すので、読み上げ名でも両方を挙げる */
export const FILE_SKILL_RELOAD_LABEL = "再読み込み";
export const FILE_SKILL_RELOAD_ARIA_LABEL = "共通スキルと組み込みスキルを再読み込み";
export const FILE_SKILL_SCOPE_LABEL: Record<FileSkillInfo["scope"], string> = {
  user: "共通",
  project: "プロジェクト",
  builtin: "組み込み",
};
export const FILE_SKILL_EMPTY_NOTE = "共通スキルはまだありません。";
export const BUILTIN_SKILL_EMPTY_NOTE = "組み込みスキルはありません。";
export const FILE_SKILL_ERROR_PREFIX = "スキルを取得できませんでした";
export const FILE_SKILL_LOADING_NOTE = "スキルを読み込んでいます…";
export const BUILTIN_SKILL_OVERRIDE_NOTE = "上書きされています（同名の共通スキルが優先されます）";
export const BUILTIN_SKILL_READONLY_NOTE = "アプリに同梱されているため、編集・削除はできません。";
/** 共通スキルをこの画面から編集できることの案内。改名できないことは新規作成のときだけ関係する */
export const FILE_SKILL_EDITABLE_NOTE = "説明と本文だけを変更できます。名前は作成時に決まり、あとから変更できません。";
/** 保存できない共通スキル (frontmatter が特殊なものなど) の前置き。理由は detail.reason に続ける */
export const FILE_SKILL_LOCKED_PREFIX = "このスキルは保存できません";
/** 保存の要求の上限。BFF の bodyGuard (64 KiB) と揃えた案内で、値は server/src/http.ts が正 */
export const FILE_SKILL_SAVE_LIMIT_NOTE =
  "保存の要求は 64 KiB までです。それより大きなスキルは閲覧だけできます (切り詰めて保存はしません)。";
/** 競合 (409) で保存を止めたときの案内。下書きは残し、再読み込みを促す */
export const FILE_SKILL_CONFLICT_NOTE =
  "他の変更と競合しました。入力した内容はこのまま残しています。再読み込みしてから、もう一度保存してください。";
export const FILE_SKILL_EDIT_LABEL = "編集";
export const FILE_SKILL_ADD_LABEL = "新しいスキル";
/** 一覧の「共通」が 0 件のときの案内。作成導線は一覧の固定フッターにあるため、そこを指す */
export const FILE_SKILL_LIST_COMMON_EMPTY_NOTE = `共通スキルはまだありません。「${FILE_SKILL_ADD_LABEL}」から作成できます。`;
export const FILE_SKILL_CREATE_HEADING = "新しいスキル";
export const FILE_SKILL_SAVE_LABEL = "保存";
export const FILE_SKILL_CANCEL_LABEL = "キャンセル";
export const FILE_SKILL_DELETE_LABEL = "削除";
export const FILE_SKILL_NAME_LABEL = "名前";
export const FILE_SKILL_NAME_READONLY_NOTE = "名前は変更できません。";
export const FILE_SKILL_DESCRIPTION_LABEL = "説明";
export const FILE_SKILL_BODY_LABEL = "本文";
/** 詳細のタブ。ファイルは root を導けるスキルだけ、使用中は読み取り専用の一覧 */
export const SKILL_TAB_BODY_LABEL = "本文";
export const SKILL_TAB_FILES_LABEL = "ファイル";
export const SKILL_TAB_USAGE_LABEL = "使用中";
/** 詳細のタブ行の読み上げ名 */
export const SKILL_DETAIL_TABS_ARIA_LABEL = "スキルの面";
/** 使用中タブの前置き。ここから割り当ては変えない (読み取り専用) */
export const SKILL_USAGE_TAB_NOTE = "このスキルを使うエージェント。切り替えは「エージェント」画面で行います。";
/** 使用中タブが空のときの案内 */
export const SKILL_USAGE_EMPTY_NOTE = "このスキルを使うユーザー定義エージェントはありません。";
/** 一覧の行に出す「使用中エージェント数」の読み上げ名。件数の意味は skillUsage.ts が正 */
export function fileSkillUsageLabel(count: number): string {
  return `使用中 ${count} 体`;
}
/** 本文の取得中 / 失敗の表示。組み込みは一覧の応答に本文が載るため、ファイルスキルだけが通る */
export const FILE_SKILL_BODY_LOADING_NOTE = "本文を読み込んでいます…";
export const FILE_SKILL_BODY_ERROR_PREFIX = "本文を取得できませんでした";

/**
 * 本文の表示。ソースは取得した生のテキスト、プレビューは同じ本文を Markdown として描く
 * (既定はプレビュー。スキルは手順書として読むものなので、まず読める形で開く)
 */
export const SKILL_BODY_VIEW_ARIA_LABEL = "本文の表示";
export const SKILL_BODY_VIEW_MODES = [
  { value: "source", label: "ソース" },
  { value: "preview", label: "プレビュー" },
] as const;
export type SkillBodyView = (typeof SKILL_BODY_VIEW_MODES)[number]["value"];
/** 本文を全画面の読み面で開く / 閉じる。狭い幅ではページの外枠が本文の高さを削る */
export const SKILL_BODY_READER_OPEN_LABEL = "全画面で読む";
export const SKILL_BODY_READER_CLOSE_LABEL = "全画面を閉じる";

/**
 * 本文の枠のヘッダに出す補足。行数はソースの行数で、プレビューに切り替えても変わらない
 * (何行のファイルを見ているかを常に同じ値で示す)
 */
export function skillBodyMetaLabel(text: string): string {
  const lines = codeLineCount(text);
  return lines > 0 ? `SKILL.md · ${lines} 行` : "SKILL.md";
}

/**
 * プレビューに渡す本文。先頭の YAML frontmatter は名前と説明でヘッダに出ているため落とす
 * (原文はソース表示で読める)。閉じの無い / 行内で閉じるものは frontmatter とみなさない。
 */
export function skillBodyPreviewText(text: string): string {
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  return match ? text.slice(match[0].length) : text;
}

/** 一覧のスコープタブ。「すべて」では組み込みを先頭に並べる */
export type FileSkillScopeTab = "all" | "builtin" | "common" | "github";
export const FILE_SKILL_SCOPE_TABS: { value: FileSkillScopeTab; label: string }[] = [
  { value: "all", label: "すべて" },
  { value: "builtin", label: "組み込み" },
  { value: "common", label: "共通" },
  { value: "github", label: "GitHub" },
];

/** GitHub 同期のスキル。「共通」タブは同期元を持たない分だけを指し、同期分は別に数える */
export const GITHUB_SKILL_GROUP_LABEL = "GitHub 同期";
export const isGithubSkill = (skill: FileSkillInfo): boolean => skill.source !== undefined;

/** 一覧の件数。スコープタブの数字は検索で絞る前の件数を出す */
export function fileSkillScopeCounts(skills: readonly FileSkillInfo[]): Record<FileSkillScopeTab, number> {
  const builtin = skills.filter((skill) => skill.scope === "builtin").length;
  const github = skills.filter(isGithubSkill).length;
  return { all: skills.length, builtin, github, common: skills.length - builtin - github };
}

/**
 * 一覧の絞り込み。**表示だけ**を絞る (個別の選択や詳細の対象には使わない)。「共通」と「GitHub」は
 * 組み込み以外を同期元の有無で分けたもの (プロジェクトも「共通」) で、「すべて」は組み込みを先頭に置く。
 */
export function filterFileSkills(
  skills: readonly FileSkillInfo[],
  scope: FileSkillScopeTab,
  query: string,
): FileSkillInfo[] {
  const inScope = (skill: FileSkillInfo): boolean => {
    if (scope === "all") return true;
    if (scope === "builtin") return skill.scope === "builtin";
    if (scope === "github") return isGithubSkill(skill);
    return skill.scope !== "builtin" && !isGithubSkill(skill);
  };
  const byScope = skills.filter(inScope);
  const ordered = scope === "all" ? [...byScope].sort((a, b) => skillGroupRank(a) - skillGroupRank(b)) : byScope;
  return filterBySearch(ordered, query, (skill) => [
    skill.name,
    skill.description,
    ...(skill.source ? [`${skill.source.owner}/${skill.source.repo}`] : []),
  ]);
}

/** 選択が無いときの右ペインの案内。作成できない状態では「新しいスキル」を案内しない (追加行も出ない) */
export const FILE_SKILL_PANE_NOTE =
  "一覧からスキルを選ぶと、説明と本文を表示します。共通スキルは「新しいスキル」から作成できます。";
export const FILE_SKILL_PANE_LOADING_NOTE = "一覧からスキルを選ぶと、説明と本文を表示します。スキルを読み込んでいます…";
export const FILE_SKILL_PANE_ERROR_NOTE =
  "一覧からスキルを選ぶと、説明と本文を表示します。一覧を取得できていないため、新しいスキルは作成できません。";

/**
 * エクスポート / インポート (`.agents/skills` の ZIP)。一覧の帯に並べる操作 (docs/api-catalog.md)。
 * 一覧は `.agents/skills` 全体、詳細ヘッダは 1 スキルだけなので、範囲をラベルで分ける。
 */
export const SKILL_EXPORT_LABEL = "エクスポート";
export const SKILL_EXPORT_ALL_LABEL = "一括エクスポート";
export const SKILL_IMPORT_LABEL = "インポート";
/** 取り込みの入口はボタン名で指す (一覧の 0 件の案内と文言を揃える) */
export const GITHUB_SKILL_EMPTY_NOTE = `GitHub で同期したスキルはまだありません。「${SKILL_IMPORT_LABEL}」から取り込めます。`;
/** スコープが 0 件のときの案内。「すべて」は他のタブを指せるので持たない */
export const FILE_SKILL_SCOPE_EMPTY_NOTE: Record<Exclude<FileSkillScopeTab, "all">, string> = {
  builtin: BUILTIN_SKILL_EMPTY_NOTE,
  common: FILE_SKILL_LIST_COMMON_EMPTY_NOTE,
  github: GITHUB_SKILL_EMPTY_NOTE,
};
/** 詳細ヘッダの単体エクスポート。一覧の帯の一括エクスポートと範囲が紛れないよう、読み上げ名にスキル名を入れる */
export const skillExportAriaLabel = (name: string): string => `${name} を${SKILL_EXPORT_LABEL}`;
/**
 * 一覧の帯のラベル。件数は一覧にある exportable な共通スキルで、ZIP のエントリ数ではない。
 * 一覧が未取得のときは 0 件と区別するため件数を出さない。
 */
export function skillExportAllLabel(count?: number): string {
  return count === undefined ? SKILL_EXPORT_ALL_LABEL : `${SKILL_EXPORT_ALL_LABEL}（${count}）`;
}
/** check の合計サイズ。ZIP の実サイズではなく、含めるファイルの合計 (ダウンロードの確認と同じ値) */
export function skillExportStartedNote(bytes: number): string {
  return `ZIP の保存を開始しました（合計 ${formatBytes(bytes)}）。`;
}
export const SKILL_EXPORT_EMPTY_NOTE = "エクスポートできるスキルがありません。";
export const SKILL_IMPORT_NOT_ZIP_NOTE = "ZIP ファイル（.zip）を選んでください。";
export const SKILL_IMPORT_DIALOG_TITLE = "ZIP をインポート";
export const SKILL_IMPORT_FILE_LABEL = "インポートする ZIP";
export const SKILL_IMPORT_PLANNING_NOTE = "ZIP の内容を確認しています…";
export const SKILL_IMPORT_APPLY_LABEL = "インポート";
export const SKILL_IMPORT_APPLYING_LABEL = "インポートしています…";
export const SKILL_IMPORT_NOTHING_NOTE = "インポートするスキルがありません。";
export const SKILL_IMPORT_PLAN_HEADING = "インポートする内容";
export const SKILL_IMPORT_SELECT_ALL_LABEL = "同名をすべて選ぶ";
export const SKILL_IMPORT_APPLIED_HEADING = "インポートしたスキル";
export const SKILL_IMPORT_SKIPPED_HEADING = "インポートしなかったスキル";
export const SKILL_IMPORT_APPLIED_NEW_NOTE = "追加しました。";
export const SKILL_IMPORT_APPLIED_REPLACED_NOTE = "同名のスキルを置き換えました。";

/** plan の 1 行の状態。インポートする / 書き込まない / 選べる / 選べないの別をここに閉じる */
export type SkillImportStatus = SandboxSkillImportPlanEntry["status"];
export const SKILL_IMPORT_STATUS_LABEL: Record<SkillImportStatus, string> = {
  new: "新規",
  identical: "内容が同一",
  conflict: "同名あり",
  invalid: "インポートしない",
};
/** GitHub 同期と同名の行は置き換えを選べない */
export const skillImportSyncedNote = (source: string): string =>
  `GitHub 同期（${source}）と同名のためインポートしません。置き換えるには先に UnSync してください。`;
export const SKILL_IMPORT_STATUS_NOTE: Record<SkillImportStatus, string> = {
  new: "インポートします。",
  identical: "内容が同じなので書き込みません。",
  conflict: "同名のスキルがあります。",
  invalid: "インポートしません。",
};

/** plan の見積り。件数はディレクトリを含む ZIP のエントリ数で、サイズは展開後 (上限の判定と同じ値) */
export function skillImportPlanNote(entries: number, bytes: number): string {
  return `ZIP のエントリ数 ${entries} 件 / 展開後 ${formatBytes(bytes)}`;
}

/** 実行前に示す件数。new は常にインポートし、identical / invalid は常に対象外で、conflict は選択分だけ */
export function skillImportSummary(imported: number, replaced: number): string {
  return replaced > 0
    ? `インポートするスキル ${imported} 件（うち同名の置き換え ${replaced} 件）`
    : `インポートするスキル ${imported} 件`;
}

/** 適用後の結果。部分適用の有無は出さず、件数だけを示す (スキルごとの内訳はダイアログの一覧) */
export function skillImportDoneNote(applied: number, skipped: number): string {
  return `スキルをインポートしました（${applied} 件 / 省略 ${skipped} 件）。`;
}

/**
 * ファイルタブの root にできるスキルディレクトリ (root 相対)。組み込みの仮想パスと root の外は
 * ここで落とし、判定は normalizeFileTreeRoot より前に行う (絶対パスは "." へ畳まれる)。
 */
export function fileSkillDir(skill: Pick<FileSkillInfo, "scope" | "relativePath">): string | null {
  if (skill.scope === "builtin") return null;
  const path = skill.relativePath;
  // バックスラッシュは区切りとして扱わない (Windows の絶対パスを root 相対と誤認しない)
  if (!path || path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:\//.test(path)) return null;
  const segments = path.split("/");
  // 親参照はツリーの root を外へ動かす (release..notes のような名前は巻き込まない)
  if (segments.some((segment) => segment === ".." || segment === "")) return null;
  if (segments.length < 2 || segments[segments.length - 1] !== "SKILL.md") return null;
  return segments.slice(0, -1).join("/");
}

/**
 * 単体でエクスポートできるのは共通の置き場の直下のスキルだけ。入れ子は一括エクスポートにも入らず、
 * インポートも直下のフォルダしか受けないので、出しても戻せない ZIP になる。
 */
export function isExportableFileSkill(skill: Pick<FileSkillInfo, "scope" | "relativePath">): boolean {
  if (skill.scope !== "user") return false;
  const [dot, skills, folder, file, ...rest] = skill.relativePath.split("/");
  return (
    dot === ".agents" &&
    skills === "skills" &&
    !!folder &&
    !folder.startsWith(".") &&
    file === "SKILL.md" &&
    rest.length === 0
  );
}

/** 一覧に並べる順。「すべて」では組み込み → 手元の共通 → GitHub 同期の順にまとめる */
function skillGroupRank(skill: FileSkillInfo): number {
  if (skill.scope === "builtin") return 0;
  return isGithubSkill(skill) ? 2 : 1;
}

/**
 * 一覧のグループ分け。組み込みと GitHub 同期は別グループで表示する (前者は読み取り専用で、
 * 後者は同期元の単位で扱う)。ここでの common は同期分も含む「組み込み以外」で、許可リストの導出に使う。
 */
export function groupFileSkills(skills: FileSkillInfo[]): { common: FileSkillInfo[]; builtin: FileSkillInfo[] } {
  const common: FileSkillInfo[] = [];
  const builtin: FileSkillInfo[] = [];
  for (const skill of skills) {
    if (skill.scope === "builtin") builtin.push(skill);
    else common.push(skill);
  }
  return { common, builtin };
}

/**
 * 行に出す注意書き。共通 / プロジェクトの重複は「どちらが有効か」、組み込みは「上書きされている」を示す
 * (組み込み側には shadowed ではなく overridden が立つ)。注意が無ければ null。
 */
export function fileSkillWarning(skill: FileSkillInfo): string | null {
  if (skill.scope === "builtin") return skill.overridden ? BUILTIN_SKILL_OVERRIDE_NOTE : null;
  if (skill.shadowed.length === 0) return null;
  const shadowed = skill.shadowed.map((item) => item.relativePath).join(", ");
  return `同名のスキルが ${skill.shadowed.length + 1} 件あります。有効: ${skill.relativePath} / 読み込まれない: ${shadowed}`;
}

/**
 * 本文のコードスパンがスキルディレクトリ配下のファイルを指すか (指すなら skill dir 相対を返す)。
 * 字句判定だけで、裸名と root 外の絶対パスは採らない (ありふれたコードスパンをリンクにしない)。
 */
export function skillFileRefPath(raw: string): string | null {
  // 本文は `scripts/run.sh --depth 3` のように「パス + 引数」で書かれることが多いので、先頭の 1 語だけを
  // パスとして見る。先頭がパスでないもの (`bash scripts/run.sh`) は採らない (コマンド行を参照にしない)
  const head = raw.split(/\s+/, 1)[0] ?? "";
  if (!head.includes("/")) return null;
  const path = matchFileRef(head);
  if (path === null || path.startsWith("/")) return null;
  return path;
}
