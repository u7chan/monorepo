import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { ArrowLeftIcon, MenuIcon } from "./icons";
import { SettingsNoteRow } from "./SettingsNoteRow";

export type SettingsPageProps = {
  onBack: () => void;
  singleColumn?: boolean;
  onOpenNav?: () => void;
};

export type SettingsPageLayoutProps = SettingsPageProps & {
  title: string;
  caption?: ReactNode;
  /** 本文の上に置くタブ行 (role="tablist")。無いページでは行ごと出さない */
  tabs?: ReactNode;
  /** タブ行と本文の間に置く面ツールバー (TabToolbar)。操作を持たない面では行ごと出さない */
  toolbar?: ReactNode;
  /** aria-live で読み上げる */
  note?: { text: string; error: boolean };
  /**
   * ページのタイトル / 説明を落として、戻る / ☰ の操作行だけにする。singleColumn で
   * 詳細を開いている間など、内容に高さを譲るときに使う (設定の外へ出る導線は落とさない)
   */
  collapseHeader?: boolean;
  children: ReactNode;
};

/**
 * 設定ページの共通の外装。ヘッダ + 本文 (+ ノート) を viewport の高さいっぱいに組む。取得と保存は
 * 各ページの hook が持ち、この外装と `*View` は描画だけを行う (facade の 3 つは例外)。
 */
export function SettingsPageLayout({
  title,
  caption,
  tabs,
  toolbar,
  note,
  singleColumn = false,
  collapseHeader = false,
  onBack,
  onOpenNav,
  children,
}: SettingsPageLayoutProps) {
  // ☰ が無いときは列も gap も作らない (空の列の分だけタイトルが右へずれる)
  const hasNavButton = onOpenNav !== undefined;
  return (
    // minmax(0,1fr) で列幅を viewport に固定する (auto だと nowrap のパス文字列に引き伸ばされる)
    <section
      className={cn(
        "grid h-full min-h-0 grid-cols-1 overflow-hidden",
        tabs && toolbar
          ? "grid-rows-[auto_auto_auto_minmax(0,1fr)_auto]"
          : tabs || toolbar
            ? "grid-rows-[auto_auto_minmax(0,1fr)_auto]"
            : "grid-rows-[auto_minmax(0,1fr)_auto]",
      )}
    >
      {/* 1 列目は ☰ だけの auto 列にし、縮むのはタイトルの列だけにする。操作を縮めると、
          ラベルが縦に数文字へ潰れる */}
      <header
        className={cn(
          "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center",
          // 下にタブか帯が続くページは、そちらが区切りを持つ (線を重ねない)
          !tabs && !toolbar && "border-b border-line",
          hasNavButton && "gap-x-2.5",
          collapseHeader ? "px-4 py-2" : singleColumn ? "px-4 pt-3.5 pb-3" : "px-6 pt-6 pb-3",
        )}
      >
        {/* singleColumn は SingleColumnBar の代わりに、狭い desktop は左バーが overlay になるため、
            どちらもここが設定ページ間を移るための nav の導線になる */}
        {onOpenNav ? (
          <button type="button" onClick={onOpenNav} aria-label="ナビゲーションを開く" className="icon-button">
            <MenuIcon />
          </button>
        ) : null}
        {/* 設定から出る導線は右端に寄せる。左端へ置くと、ナビを開くつもりのタップが退出になり、
            未保存の下書きも確認なしで消える。☰ の位置はチャットバーと揃える */}
        <div className="col-start-2 flex min-w-0 items-center gap-2.5">
          <div className="min-w-0 flex-1">
            {collapseHeader ? null : (
              <>
                <h2 className="text-xl font-semibold text-ink-strong">{title}</h2>
              </>
            )}
          </div>
          {/* desktop はサイドバーに同じ「アプリに戻る」が並ぶので出さない。singleColumn はサイドバーが
              drawer の中なので、1 タップで戻れる導線を右端に出す */}
          {singleColumn ? (
            <button type="button" onClick={onBack} className="btn-quiet min-h-11 shrink-0">
              <ArrowLeftIcon />
              アプリに戻る
            </button>
          ) : null}
        </div>
        {/* singleColumn は説明を次の行へ出して全幅で読ませる。☰ / 戻る と横に並べると説明の幅が
            ボタンに削られ、同じ長さの文でも画面ごとに折り返しが変わる */}
        {collapseHeader || !caption ? null : (
          <div
            className={cn(
              "mt-1 min-w-0 text-xs leading-relaxed text-ink-muted",
              singleColumn ? "col-span-full" : "col-start-2",
            )}
          >
            {caption}
          </div>
        )}
      </header>

      {tabs}

      {toolbar}

      {children}

      {/* ノートが無いページでは行ごと出さない (空の帯を残さない) */}
      {note ? <SettingsNoteRow note={note} /> : null}
    </section>
  );
}
