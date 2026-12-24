/**
 * 共有で自動除外する危険ファイルの見せ方と、パス単位の解除の下書き。検出ルールは持たず、BFF の判定だけを写す
 * （契約は docs/static-sharing-design.md#危険ファイルの検出）。
 */
import type { SharedContentDangerousFile, SharedContentPreviewResponse, SharedContentResponse } from "../types";

/** 値の正は `server/src/shared-content-detection.ts`（受付時にもう一度検証される） */
export const SHARE_RELEASED_MAX_PATHS = 100;

export const SHARE_DANGEROUS_NOTE =
  "名前から鍵や環境設定と判断したファイルは、自動で公開から除きます。ありふれた名前のファイルに書かれた秘密は検出できません。";
export const SHARE_DANGEROUS_NONE_NOTE = "該当するファイルはありません。";
export const SHARE_DANGEROUS_UNCHECKED_NOTE =
  "検出は未確認です。公開時に見つかったファイルは自動で除き、完了後に表示します。";
export const SHARE_DANGEROUS_TRUNCATED_NOTE = "ほかにもあります。表示していないファイルも除きます。";
export const SHARE_DANGEROUS_LIVE_NOTE =
  "公開中の版は、自動の除外より前のものか、更新が完了していないものです。該当するファイルが入っている場合は、更新すると公開物から消えます。";
export const SHARE_RELEASED_SAVED_NOTE = "解除したファイルは、次の更新でも解除したままです。";
export const SHARE_EXCLUDED_LABEL = "公開しません";
export const SHARE_RELEASED_LABEL = "解除済み";
export const SHARE_RELEASED_PRESENT_LABEL = "解除済みのため公開されます";
/** 解除は検出だけに効く。ファイルが無い場合と、名前の除外に当たる場合を区別できないので両方を書く */
export const SHARE_RELEASED_ABSENT_LABEL = "解除済みですが、今回は公開されません（ファイルが無いか、ほかの除外に該当）";
export const SHARE_RELEASED_BROKEN_NOTE =
  "除外を解除した記録を読み取れません。どのファイルを公開するか決め直すまで公開できません。";
export const SHARE_RELEASED_RESET_NOTE = "「危険なファイル」を設定し直すと公開できます。";
/** 管理一覧の更新・再試行を止める理由 */
export const SHARED_CONTENT_RELEASED_BROKEN_UPDATE_NOTE =
  "危険なファイルの除外を解除した記録を読み取れないため更新できません";
export const SHARED_CONTENT_RELEASED_BROKEN_ROW_NOTE =
  "危険なファイルの除外を解除した記録を読み取れません。会話の共有ダイアログで設定し直すと更新できます。";
export const SHARED_CONTENT_AUTO_EXCLUDED_STALE_NOTE =
  "直近の更新は完了していません。公開中の版には、このファイルが残っている可能性があります。";

const REASON_LABELS: Record<SharedContentDangerousFile["reason"], string> = {
  env: "環境設定",
  "private-key": "秘密鍵や証明書",
  credentials: "認証情報",
};

export function dangerousReasonLabel(reason: SharedContentDangerousFile["reason"]): string {
  return REASON_LABELS[reason];
}

/** 編集した解除。どの共有物への編集かを持つ（null は新規） */
export type ShareReleasedDraft = { targetId: string | null; paths: readonly string[] };

const NO_PATHS: readonly string[] = [];

/**
 * ダイアログが扱う解除パス。null は保存値の破損で、設定し直すまで公開に使えない。
 * 更新先が変わった下書きは、追加除外と違って合流しない（捨てても公開する範囲は狭くなるだけ）。
 */
export function shareReleasedPaths(
  draft: ShareReleasedDraft | null,
  target: Pick<SharedContentResponse, "id" | "releasedPaths"> | undefined,
): readonly string[] | null {
  if (draft !== null && draft.targetId === (target?.id ?? null)) return draft.paths;
  return target === undefined ? NO_PATHS : target.releasedPaths;
}

export type ShareDetection = SharedContentPreviewResponse["dangerous"];

export type ShareDangerousRow = {
  path: string;
  /** 今の公開元に無い解除済みのパスは、検出の理由を持たない */
  reason: SharedContentDangerousFile["reason"] | null;
  released: boolean;
  /** 解除済みのファイルが公開されるか。確認できていない間は null */
  present: boolean | null;
};

/**
 * 検出結果と解除を 1 つの一覧へ合わせる。解除しても並びを変えない（行が詰まると、同じ位置の次のクリックが
 * 別のファイルを解除する）。`settled` は、検出結果が今の解除を反映しているか。
 */
export function shareDangerousRows(
  detection: ShareDetection | null,
  releasedPaths: readonly string[],
  settled: boolean,
): ShareDangerousRow[] {
  const found = new Map([...(detection?.files ?? []), ...(detection?.released ?? [])].map((file) => [file.path, file]));
  const present = new Set((detection?.released ?? []).map((file) => file.path));
  const known = settled && detection?.checked === true;
  return [...new Set([...found.keys(), ...releasedPaths])].sort().map((path) => {
    const released = releasedPaths.includes(path);
    return {
      path,
      reason: found.get(path)?.reason ?? null,
      released,
      present: released && known ? present.has(path) : null,
    };
  });
}

type AutoExcludedItem = Pick<SharedContentResponse, "autoExcluded" | "status">;

/** 直近の公開処理で除いたファイルの見出し。無ければ null。公開処理中は前回の記録なので出さない */
export function sharedContentAutoExcludedSummary(item: AutoExcludedItem): string | null {
  const record = item.autoExcluded;
  if (record === null || record.files.length === 0 || item.status === "publishing") return null;
  return `直近の公開処理で自動除外 ${record.files.length} 件${record.truncated ? "以上" : ""}`;
}

/** 成功で終わっていない更新の記録は公開中の版と一致しないことがあるので、消えたと読ませない */
export function sharedContentAutoExcludedStale(item: AutoExcludedItem): boolean {
  return item.status === "published" && item.autoExcluded?.confirmed === false;
}

/** 公開中の版に、いまは自動で除くファイルが入っていることがあり得るか（検出より前の公開か、結果が未確定） */
export function sharedContentMayHoldDangerous(
  item: Pick<SharedContentResponse, "autoExcluded" | "publishedAt">,
): boolean {
  return item.publishedAt !== null && item.autoExcluded?.confirmed !== true;
}

export function sharedContentReleasedSummary(paths: readonly string[]): string {
  return `危険なファイルの除外を解除 ${paths.length} 件（次の更新で使います）`;
}

const CONFIRM_PATHS = 5;

/** 管理一覧の更新の確認に出す行。プレビューが無いので、何が起きるかと解除済みのパスを示す */
export function sharedContentDangerousConfirmLines(
  item: Pick<SharedContentResponse, "releasedPaths" | "autoExcluded" | "publishedAt">,
): string[] {
  const released = item.releasedPaths ?? [];
  const rest = released.length - CONFIRM_PATHS;
  return [
    sharedContentMayHoldDangerous(item)
      ? "鍵や環境設定と判断したファイルは自動で除きます。前回の公開に含まれていた場合は、公開物から消えます。"
      : "鍵や環境設定と判断したファイルは自動で除き、完了後に一覧へ表示します。",
    ...(released.length === 0
      ? []
      : [
          `除外を解除したファイル: ${released.slice(0, CONFIRM_PATHS).join(", ")}${rest > 0 ? ` ほか ${rest} 件` : ""}`,
        ]),
  ];
}
