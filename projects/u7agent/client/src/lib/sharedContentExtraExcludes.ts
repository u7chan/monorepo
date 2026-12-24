/**
 * 共有物ごとの追加除外の下書きと文言。共通の除外に足すだけの一覧で、規則は共通の除外と同じ
 * （契約は docs/static-sharing-design.md#公開の除外）。
 */
import type { SharedContentResponse } from "../types";
import { validateSharedContentExcludeNames } from "./sharedContentExclusions";
import type { SharePrimaryAction } from "./sharedContents";

/** 値の正は `server/src/shared-content-rules.ts`（保存時にもう一度検証される） */
export const SHARE_EXTRA_MAX_NAMES = 100;
const SHARE_EXTRA_MAX_NAME_LENGTH = 200;

export const SHARE_EXTRA_NOTE =
  "共通の除外に加えて、この公開物だけで落とす名前です。階層に関係なく、名前が完全に一致するファイルとフォルダを除きます。";
export const SHARE_EXTRA_SAVED_NOTE = "公開を受け付けると保存し、次の更新でも使います。";
export const SHARE_EXTRA_BROKEN_NOTE =
  "保存済みの除外を読み取れません。除外していたファイルが公開されないよう、設定し直すまで公開できません。";
export const SHARE_EXTRA_RESET_NOTE = "「この公開物の除外」を設定し直すと公開できます。";
export const SHARE_EXTRA_PENDING_NOTE = "入力中の除外名があります。「追加」を押すか、入力を消してください。";
export const SHARE_EXTRA_RESOLVING_NOTE = "保存済みの除外を確認しています。";
/** 管理一覧の更新・再試行を止める理由 */
export const SHARED_CONTENT_EXTRA_BROKEN_UPDATE_NOTE = "この公開物の除外を読み取れないため更新できません";
export const SHARED_CONTENT_EXTRA_BROKEN_ROW_NOTE =
  "この公開物の除外を読み取れません。会話の共有ダイアログで設定し直すと更新できます。";

/** 編集した一覧。どの共有物への編集かを持つ（null は新規か、更新先が決まる前の編集） */
export type ShareExtraDraft = { targetId: string | null; names: readonly string[] };

type ShareExtraTarget = Pick<SharedContentResponse, "id" | "extraExcludeNames">;

const NO_NAMES: readonly string[] = [];

/** ダイアログが扱う追加除外。null は保存値の破損で、設定し直す（下書きを作る）まで公開に使えない */
export function shareExtraExcludeNames(
  draft: ShareExtraDraft | null,
  target: ShareExtraTarget | undefined,
): readonly string[] | null {
  if (draft !== null && draft.targetId === (target?.id ?? null)) return draft.names;
  if (target === undefined) return NO_NAMES;
  const saved = target.extraExcludeNames;
  // 更新先が後から決まったときに捨てると、足した名前が黙って公開される。破損した保存値は合流で隠さない
  if (draft?.targetId === null && saved !== null) return [...new Set([...saved, ...draft.names])];
  return saved;
}

/** 1 件足す。保存ボタンを持たない一覧なので、不正な名前は足す時点で理由を返す */
export function addShareExtraExcludeName(
  names: readonly string[],
  raw: string,
): { names: readonly string[]; error?: string } {
  const name = raw.trim();
  if (name === "" || names.includes(name)) return { names };
  const next = [...names, name];
  const error = validateSharedContentExcludeNames(
    { excludeNames: next },
    SHARE_EXTRA_MAX_NAMES,
    SHARE_EXTRA_MAX_NAME_LENGTH,
  );
  return error === undefined ? { names: next } : { names, error };
}

/**
 * 更新先が決まる前か。この間に押すと、既存の共有物を更新せずに新しい URL を作り得る。
 * プレビューの失敗では塞がない（公開元が分からないときは新規だけを受け付ける）。
 */
export function shareExtraResolving(input: {
  listLoading: boolean;
  previewLoading: boolean;
  sourcePath: string | null;
  items: readonly unknown[];
}): boolean {
  if (input.sourcePath !== null) return input.listLoading;
  if (!input.previewLoading) return false;
  return input.listLoading || input.items.length > 0;
}

/** 追加除外のために公開を押せない理由 */
export function shareExtraBlockedReason(input: {
  names: readonly string[] | null;
  input: string;
  resolving: boolean;
  primary: SharePrimaryAction["kind"];
}): string | undefined {
  if (input.primary === "publishing" || input.primary === "missing") return undefined;
  if (input.resolving) return SHARE_EXTRA_RESOLVING_NOTE;
  if (input.names === null) return SHARE_EXTRA_RESET_NOTE;
  return input.input.trim() === "" ? undefined : SHARE_EXTRA_PENDING_NOTE;
}

/** 保存値は「次に公開する内容」で、配信中の版に使った値とは限らないことを見出しで示す */
export function sharedContentExtraSummary(names: readonly string[]): string {
  return `この公開物の除外 ${names.length} 件（次の更新で使います）`;
}
