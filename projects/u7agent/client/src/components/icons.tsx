import type { CSSProperties, ReactNode } from "react";
import { cn } from "../lib/cn";
import type { FileKind } from "../lib/fileKind";

/** 実行中スピナー (jump ローダー) の弧。240 viewBox の中心 (120,120) から 4 本の弧が出る。
 * dash の長さは円周 (2πr) をそのまま使い、大きい弧ほど長く回る。 */
const RUN_SPINNER_ARCS: {
  key: string;
  className: string;
  cx: number;
  cy: number;
  r: number;
  dasharray: string;
  dashoffset: number;
}[] = [
  { key: "a", className: "run-spinner-a", cx: 120, cy: 120, r: 105, dasharray: "0 660", dashoffset: -330 },
  { key: "b", className: "run-spinner-b", cx: 120, cy: 120, r: 35, dasharray: "0 220", dashoffset: -110 },
  { key: "c", className: "run-spinner-c", cx: 85, cy: 120, r: 70, dasharray: "0 440", dashoffset: 0 },
  { key: "d", className: "run-spinner-d", cx: 155, cy: 120, r: 70, dasharray: "0 440", dashoffset: 0 },
];

/** 実行中スピナー。点に閉じた 4 本の弧が開いて回るのを 2 秒で 2 回繰り返す (styles/index.css)。
 * 色は置いた場所の用途で選ぶ。focus は線・リング用のトークン (各プリセットで隣接面に 3:1 以上) */
export function RunSpinnerIcon({ tone = "soft" }: { tone?: "soft" | "focus" | "on-accent" | "danger" } = {}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 240"
      className={cn(
        "run-spinner size-3.5 shrink-0",
        tone === "on-accent"
          ? "text-on-accent"
          : tone === "focus"
            ? "text-focus"
            : tone === "danger"
              ? "text-danger-text"
              : "text-ink-soft",
      )}
    >
      {RUN_SPINNER_ARCS.map((arc) => (
        <circle
          key={arc.key}
          className={arc.className}
          cx={arc.cx}
          cy={arc.cy}
          r={arc.r}
          strokeWidth="20"
          strokeDasharray={arc.dasharray}
          strokeDashoffset={arc.dashoffset}
        />
      ))}
    </svg>
  );
}

/**
 * 実行状況 (全スペース横断のダッシュボード)。並列に動く会話をまとめて見る画面の導線に使う。
 * ランの状態を表す図形ではないので、スピナーやドットとは混ぜない。
 */
export function ActivityIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M1.5 9h2.25l1.5-4.5 2.5 7.5 1.75-3h4.5" />
    </svg>
  );
}

export function MenuIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className="size-4"
    >
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className="size-3.5"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function ArrowLeftIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M12.5 8H3.75" />
      <path d="M7.25 3.75 3 8l4.25 4.25" />
    </svg>
  );
}

/**
 * 送信 (↑) と「最新のメッセージへ移動」 (↓) の縦の矢印。2 つは上下の鏡像で、軸の端は山の頂点に重ねる。
 * 頂点より軸が伸びると先だけが出っ張って見えるため、片方だけ形を直さないよう 1 か所で組む
 */
function VerticalArrowIcon({ direction }: { direction: "up" | "down" }) {
  const up = direction === "up";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d={up ? "M8 13.25V2.75" : "M8 2.75V13.25"} />
      <path d={up ? "M3.5 7.25 8 2.75l4.5 4.5" : "M3.5 8.75 8 13.25l4.5-4.5"} />
    </svg>
  );
}

export function ArrowUpIcon() {
  return <VerticalArrowIcon direction="up" />;
}

export function ArrowDownIcon() {
  return <VerticalArrowIcon direction="down" />;
}

/**
 * 取り直しの円弧と矢印 (矢印の向きは時計回り)。
 * 押した瞬間の 1 回転はボタン (ReloadButton) が足す (ここは静止した図形だけを持つ)。
 */
export function ReloadGlyph() {
  return (
    <>
      <path d="M14 8a6 6 0 1 1-6-6c1.68 0 3.28.67 4.48 1.83L14 5.33" />
      <path d="M14 2v3.33h-3.33" />
    </>
  );
}

/** 更新 / 再試行の操作ボタン。ReloadButton と同じ印を使い、押した後の回転は付けない */
export function RefreshIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <ReloadGlyph />
    </svg>
  );
}

/** 作業フォルダの git ブランチ。線と左上の点は「いまの head」、右上の点は分岐先を表す */
export function GitBranchIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3 shrink-0"
    >
      <path d="M4 2v8" />
      <circle cx="12" cy="4" r="2" />
      <circle cx="4" cy="12" r="2" />
      <path d="M12 6a6 6 0 0 1-6 6" />
    </svg>
  );
}

/** 項目の追加 (文字の「＋」はベースラインが揃わないため図形で描く) */
export function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className="size-4 shrink-0"
    >
      <path d="M8 3.25v9.5M3.25 8h9.5" />
    </svg>
  );
}

/** ステッパーの減少側。文字の「−」を使わない理由は PlusIcon と同じ */
export function MinusIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className="size-4 shrink-0"
    >
      <path d="M3.25 8h9.5" />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M2.75 4.5h10.5" />
      <path d="M6.5 4.5V3.25c0-.41.34-.75.75-.75h1.5c.41 0 .75.34.75.75V4.5" />
      <path d="M4.25 4.5l.62 8.04c.04.51.47.9.98.9h4.3c.51 0 .94-.39.98-.9L11.75 4.5" />
    </svg>
  );
}

/** 履歴のクリア (消すが会話は残す)。削除のゴミ箱と読み分けられるよう、消しゴムの形にする */
export function EraserIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M6.25 13.25h6.5" />
      <path d="M3.4 9.1l5.7-5.7a1 1 0 0 1 1.4 0l1.8 1.8a1 1 0 0 1 0 1.4l-4.6 4.6H4.2z" />
      <path d="M6.75 5.75l3.5 3.5" />
    </svg>
  );
}

/** 行のリネームボタンの鉛筆 (削除のゴミ箱と同じ寸法にそろえる) */
export function PencilIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M11.25 2.75l2 2-7.5 7.5-2.6.6.6-2.6z" />
      <path d="M9.75 4.25l2 2" />
    </svg>
  );
}

/** 引っ越し (別の容器へ移す)。仕切りを跨ぐ形にして、単なる右向きの矢印 (次へ進む) と区別する */
export function MoveIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M3.25 3v10" />
      <path d="M6.75 8h6.5" />
      <path d="M10.25 5 13.25 8l-3 3" />
    </svg>
  );
}

/** ダウンロードの矢印。行の操作では small を使い、リネーム / 削除と寸法をそろえる */
export function DownloadIcon({ small = false }: { small?: boolean } = {}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", small ? "size-3.5" : "size-4")}
    >
      <path d="M8 2.75v7.5" />
      <path d="M4.75 7l3.25 3.25L11.25 7" />
      <path d="M3 13.25h10" />
    </svg>
  );
}

/** アップロードの矢印。ダウンロードと対にして、手元のファイルを読み込む側を示す */
export function UploadIcon({ small = false }: { small?: boolean } = {}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", small ? "size-3.5" : "size-4")}
    >
      <path d="M8 13.25v-7.5" />
      <path d="M4.75 9 8 5.75 11.25 9" />
      <path d="M3 2.75h10" />
    </svg>
  );
}

/** 共有。外へ出す箱と上向きの矢印で、公開 URL を配ることを示す */
export function ShareIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M8 2.75v7.5" />
      <path d="M5.25 5.5 8 2.75l2.75 2.75" />
      <path d="M4 8.75H3.5A1.5 1.5 0 0 0 2 10.25v2A1.5 1.5 0 0 0 3.5 13.75h9a1.5 1.5 0 0 0 1.5-1.5v-2a1.5 1.5 0 0 0-1.5-1.5H12" />
    </svg>
  );
}

/** パス行の「新しいタブで開く」。右上へ抜ける矢印で、アプリの外 (ブラウザのタブ) へ出ることを示す */
export function ExternalLinkIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      {/* 枠は右上を開けて描く (矢印が枠を突き抜けて見えるように) */}
      <path d="M13.5 9.5V12a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V5A1.5 1.5 0 0 1 4 3.5h2.5" />
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5 7.75 8.25" />
    </svg>
  );
}

/** QR コード。3 つの位置検出パターンとデータモジュールで、コード自体の形を示す */
export function QrCodeIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <rect x="2.5" y="2.5" width="4" height="4" rx="1" />
      <rect x="9.5" y="2.5" width="4" height="4" rx="1" />
      <rect x="2.5" y="9.5" width="4" height="4" rx="1" />
      <path d="M9.5 9.5h1.5v1.5H9.5z" />
      <path d="M13.5 9.5V11" />
      <path d="M9.5 13v.5" />
      <path d="M12 12h1.5v1.5" />
    </svg>
  );
}

export function PowerIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M8 2v6" />
      <path d="M4.5 3.5a5.5 5.5 0 1 0 7 0" />
    </svg>
  );
}

/** サービスの停止 (塗りの四角)。起動と形で区別する。`large` は入力欄の主ボタン用 (円に合わせて大きく描く) */
export function StopIcon({ large = false }: { large?: boolean } = {}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="currentColor"
      className={cn("shrink-0", large ? "size-6" : "size-3.5")}
    >
      <rect x="4" y="4" width="8" height="8" rx="1.5" />
    </svg>
  );
}

/** 行の ⋯ ボタン (横並びの点 3 つ) */
export function MoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="size-3.5 shrink-0">
      <circle cx="3.5" cy="8" r="1.15" />
      <circle cx="8" cy="8" r="1.15" />
      <circle cx="12.5" cy="8" r="1.15" />
    </svg>
  );
}

/**
 * 並べ替えのグリップ (縦 2 列の点 6 個)。掴む位置を ⋯ と取り違えないよう、点の並びの向きで分ける。
 */
export function GripIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="size-3.5 shrink-0">
      <circle cx="6.25" cy="5" r="1.15" />
      <circle cx="9.75" cy="5" r="1.15" />
      <circle cx="6.25" cy="8" r="1.15" />
      <circle cx="9.75" cy="8" r="1.15" />
      <circle cx="6.25" cy="11" r="1.15" />
      <circle cx="9.75" cy="11" r="1.15" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M3.5 8.5 6.75 11.5 12.5 4.75" />
    </svg>
  );
}

/**
 * 設定 (歯車の絵文字は字形が変わるため図形で描く)。8 枚歯は 16px で線が密になり歯車に見えないので
 * 6 枚歯にし、中心の穴は r 2 (これ未満だと 16px で点に見える)。
 */
export function GearIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M9.71 3.3 9.51 1.47 6.49 1.47 6.29 3.3 4.79 4.17 3.1 3.43 1.59 6.04 3.08 7.13 3.08 8.87 1.59 9.96 3.1 12.57 4.79 11.83 6.29 12.7 6.49 14.53 9.51 14.53 9.71 12.7 11.21 11.83 12.9 12.57 14.41 9.96 12.92 8.87 12.92 7.13 14.41 6.04 12.9 3.43 11.21 4.17Z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  );
}

/**
 * アプリのマーク (左バーのロゴ)。文字の「✦」は自前ホストのフォントにグリフが無く OS のフォントへ
 * フォールバックするため、字形・大きさ・位置が端末ごとに変わる (favicon.svg の星は 16px では腕が細い)。
 */
export function LogoStarIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="size-4 shrink-0">
      <path d="M8 2.5Q9.17 6.83 13.5 8Q9.17 9.17 8 13.5Q6.83 9.17 2.5 8Q6.83 6.83 8 2.5Z" />
    </svg>
  );
}

/** エージェント (設定ナビ)。エージェントごとの違いは文字で示すので、行の印はこの 1 種類で足りる */
export function SparkleIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M8 2.25 9.55 6.45 13.75 8 9.55 9.55 8 13.75 6.45 9.55 2.25 8 6.45 6.45Z" />
    </svg>
  );
}

/** スキル (設定ナビ) */
export function BoltIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M9.4 2.5 4.25 8.75h3.1L6.7 13.5l5.05-6.25h-3.1z" />
    </svg>
  );
}

export function ClipIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <path d="M9.9 4.3 5.2 9a2.1 2.1 0 0 0 3 3l4.4-4.4a3.4 3.4 0 0 0-4.8-4.8L3.4 7.2a4.7 4.7 0 0 0 0 6.7" />
    </svg>
  );
}

/** チャットのスキル一覧 (入力補助)。行の印は「一覧」で示す (スキルの種類は文字で出る) */
export function SkillListIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M5.75 4.25h7.5" />
      <path d="M5.75 8h7.5" />
      <path d="M5.75 11.75h7.5" />
      <path d="M3 4.25h.01" />
      <path d="M3 8h.01" />
      <path d="M3 11.75h.01" />
    </svg>
  );
}

/** コンテンツ生成 (設定ナビ)。生成する素材 (画像・音声) の代表として絵の枠で表す */
export function ImageIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" />
      <circle cx="5.65" cy="6.4" r="1" />
      <path d="M3 11.9 6.35 8.6c.3-.3.78-.3 1.08 0L11 12.1" />
    </svg>
  );
}

/** 音声（TTS）の試行。履歴の行の印に使う。マイクの輪郭だけで音声と読ませる */
export function SpeechIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5 shrink-0"
    >
      <rect x="6.1" y="2.4" width="3.8" height="6.4" rx="1.9" />
      <path d="M4.4 7.3v.6a3.6 3.6 0 0 0 7.2 0v-.6" />
      <path d="M8 11.5v2.1" />
      <path d="M5.7 13.6h4.6" />
    </svg>
  );
}

/** BGM の試行。履歴の行の印に使う。8 分音符 2 つを連桁で結び、音声のマイクと形で区別する */
export function MusicIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5 shrink-0"
    >
      <path d="M6.3 11.2V4.3l5.4-1.2v6.6" />
      <circle cx="5.15" cy="11.2" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="10.55" cy="9.7" r="1.25" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Web 検索 (設定ナビ)。虫眼鏡 */
export function SearchIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      className="size-4 shrink-0"
    >
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.15 10.15 13.5 13.5" />
    </svg>
  );
}

/** 音声入力 (設定ナビ)。マイクのカプセルと受け皿 */
export function MicrophoneIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <rect x="6.25" y="2.5" width="3.5" height="6.5" rx="1.75" />
      <path d="M4.25 7.75a3.75 3.75 0 0 0 7.5 0" />
      <path d="M8 11.5v2" />
    </svg>
  );
}

/** 外観 (設定ナビ)。明暗の半円でテーマ切替を表す (この画面の内容はテーマの選択だけ) */
export function ThemeIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className="size-4 shrink-0"
    >
      <circle cx="8" cy="8" r="5.5" />
      <path fill="currentColor" stroke="none" d="M8 2.5a5.5 5.5 0 0 1 0 11z" />
    </svg>
  );
}

export function ChartIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M2.5 13.5h11M4.5 11V8M8 11V3M11.5 11V6" />
    </svg>
  );
}

/** ランタイム設定。 */
export function GaugeIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M2.5 11.75a6 6 0 1 1 11 0" />
      <path d="m8 8 2.5-2.25M4.5 11.75h7" />
      <circle cx="8" cy="8" r=".75" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * ベルの図形 (輪郭・舌・鳴っている印)。ringing は「鳴っている」で、左右に音の線が増える。
 * 押した瞬間の揺れ・音の輪・きらめきはトグルの NotifyBell が重ねる (ここは静止した図形だけを持つ)。
 */
export function BellGlyph({ ringing = false }: { ringing?: boolean }) {
  return (
    <>
      <path d="M4.25 11.25V8.25a3.75 3.75 0 0 1 7.5 0v3" />
      <path d="M2.9 11.25h10.2" />
      {ringing ? <path d="M1.7 2.8 3.2 4.3M14.3 2.8 12.8 4.3" /> : null}
      <circle cx="8" cy="12.9" r=".9" fill="currentColor" stroke="none" />
    </>
  );
}

/**
 * 通知 (設定ナビの入口と、会話ごとの状態印)。色は呼び出し側の text-* に従う。
 * 消える状態の印なので、押した瞬間の演出は持たない (NotifyBell)。
 */
export function BellIcon({ ringing = false }: { ringing?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <BellGlyph ringing={ringing} />
    </svg>
  );
}

export function PinIcon({ small = false }: { small?: boolean } = {}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", small ? "size-3" : "size-4")}
    >
      <path d="M5 2.5h6l-.55 4.15L13 9v1H3V9l2.55-2.35L5 2.5Z" />
      <path d="M8 10v3.5" />
    </svg>
  );
}

/** 送りの chevron (ChevronIcon の鏡像)。質問カードの前の質問などに使う */
export function ChevronLeftIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <path d="M9.75 4.25L6 8l3.75 3.75" />
    </svg>
  );
}

export function ArrowRightIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
    >
      <path d="M3.5 8h8.75" />
      <path d="M8.75 3.75 13 8l-4.25 4.25" />
    </svg>
  );
}

/** ツリーの展開 (開いているときは親側で回転させる) */
export function ChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <path d="M6.25 4.25L10 8l-3.75 3.75" />
    </svg>
  );
}

/** 折りたたみ (details/summary) の開閉。開いた状態の回転は CSS (.disclosure-chevron) が持つ */
export function DisclosureChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="disclosure-chevron size-3 shrink-0"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/**
 * 状態行のモデル名 / Effort のトリガーに添える down chevron。`CollapseChevronIcon` は
 * `.user-message-chevron` の回転 CSS を拾い、`ChevronIcon` は 14px で状態行には大きい
 */
export function ChevronDownIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-2.5 shrink-0"
    >
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  );
}

/** 押すと候補から選び直せる見出しに添える上下の chevron */
export function SelectorIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <path d="M5 6.25 8 3.25l3 3M5 9.75l3 3 3-3" />
    </svg>
  );
}

/**
 * user の長文折りたたみ (UserMessageBody) の開閉。開いた状態の回転は CSS が
 * button の `aria-expanded` を見て行う (.user-message-chevron)
 */
export function CollapseChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="user-message-chevron size-3 shrink-0"
    >
      <path d="M4.25 6.25 8 10l3.75-3.75" />
    </svg>
  );
}

/**
 * フォルダ (ツリーの行と見出し)。開いているときは手前のパネルを傾けて塗る (輪郭のままだと開閉が
 * chevron の回転だけになる)。色は `[data-file-icons]` の配下だけで切り替える。
 */
export function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="file-folder size-4 shrink-0"
    >
      {open ? (
        <>
          <path
            className="icon-doc"
            d="M2.5 11.6V5.5c0-.6.4-1 1-1h2.35c.29 0 .56.12.75.34l.78.92h4.12c.6 0 1 .4 1 1v1.14"
          />
          <path
            className="icon-front"
            d="M5.15 8.15Q5.4 7.95 5.75 7.95h6.1q.6 0 .65.65l-.7 2.95q-.1.5-.65.5H3.5q-.55 0-.4-.55L4.6 8.6q.15-.45.55-.45Z"
            fill="currentColor"
            fillOpacity="0.2"
          />
        </>
      ) : (
        <path
          className="icon-doc"
          d="M2.5 5.5c0-.6.4-1 1-1h2.35c.29 0 .56.12.75.34l.78.92h4.12c.6 0 1 .4 1 1v4.24c0 .6-.4 1-1 1h-8c-.6 0-1-.4-1-1z"
        />
      )}
    </svg>
  );
}

/**
 * ファイル種別 (FileKind) の模様。書類の輪郭の中に置くため、16px で潰れない太さと大きさに留める。
 * 括弧類は「角・丸・山」で書き分け、曲線で描くと 16px では塊になるため角を丸めた直線で表す。
 */
const FILE_MARKS: Record<FileKind, ReactNode> = {
  code: (
    <>
      <path d="M7.15 7.25 6.1 9.2l1.05 1.95" />
      <path d="M8.85 7.25 9.9 9.2 8.85 11.15" />
    </>
  ),
  markup: (
    <>
      <path d="M6.4 9.3l1.75-1.75c.2-.2.46-.3.74-.3h.86c.28 0 .5.22.5.5v.86c0 .28-.11.54-.3.74L8.2 11.1c-.4.4-1.05.4-1.45 0l-.35-.35c-.4-.4-.4-1.05 0-1.45z" />
      <circle cx="9.1" cy="8.6" r=".35" />
    </>
  ),
  data: (
    <>
      <path d="M7.4 6.9c-.35 0-.55.25-.55.6v1.05c0 .35-.25.65-.6.65.35 0 .6.3.6.65v1.05c0 .35.2.6.55.6" />
      <path d="M8.6 6.9c.35 0 .55.25.55.6v1.05c0 .35.25.65.6.65-.35 0-.6.3-.6.65v1.05c0 .35-.2.6-.55.6" />
    </>
  ),
  style: <path d="M7 7.3v4M9 7.3v4M6.15 8.35h3.7M6.15 10.25h3.7" />,
  image: (
    <>
      <circle cx="7" cy="8.2" r=".55" />
      <path d="M5.8 11.3l1.9-1.9c.2-.2.52-.2.72 0l1.55 1.55" />
    </>
  ),
  audio: (
    <>
      <path d="M7.35 11.05V7.15l3.3-.75v3.7" />
      <circle cx="6.6" cy="11.05" r=".75" />
      <circle cx="9.9" cy="10.3" r=".75" />
    </>
  ),
  shell: (
    <>
      <path d="M6.35 7.4 7.6 9.3 6.35 11.2" />
      <path d="M8.45 11.2h2.4" />
    </>
  ),
  lock: (
    <>
      <rect x="6.2" y="8.55" width="3.6" height="2.9" rx=".5" />
      <path d="M7.1 8.55v-.85a.9.9 0 0 1 1.8 0v.85" />
    </>
  ),
  text: <path d="M6.15 7.3h3.7M6.15 9.3h3.7M6.15 11.3h2.4" />,
};

/**
 * プロバイダーの認証状態 (鍵 = 使える資格情報があるか)。色は呼び出し側の text-* に従う。
 * 横向きの鍵は 14px で丸と軸が同じ高さに潰れて読めないため、斜めに置いて歯を輪郭から外す。
 */
export function KeyIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <circle cx="5.5" cy="10.5" r="2.7" />
      <path d="M7.4 8.6 12.6 3.4" />
      <path d="M10.4 5.6 11.8 7M12.1 3.9 13.5 5.3" />
    </svg>
  );
}

/**
 * 入力欄の値を見せる / 隠す。作業環境 → 環境変数の値欄だけが使う (保存済みの値の表示には使わない)。
 * 見せるときは瞳孔を足して、線の本数だけに頼らない。
 */
export function EyeIcon({ open = false }: { open?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M1.5 8S4 4 8 4s6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4Z" />
      {open ? <circle cx="8" cy="8" r="1.9" /> : <path d="M3 13 13 3" />}
    </svg>
  );
}

/** クリップボードへのコピー。エージェント設定では名前だけを渡すため、値のコピー導線は作らない */
export function CopyIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <rect x="5.75" y="5.75" width="7.5" height="7.5" rx="1.5" />
      <path d="M10.25 5.5V4a1.5 1.5 0 0 0-1.5-1.5h-4.5A1.5 1.5 0 0 0 2.75 4v4.5a1.5 1.5 0 0 0 1.5 1.5H5.75" />
    </svg>
  );
}

/** ツリーのファイル行。模様の種類は `fileKind` が拡張子から決める */
export function FileIcon({ kind = "text" }: { kind?: FileKind }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      // 種類色は CSS 側 ([data-file-icons] の配下) が引く。ツリー以外では使われない
      style={{ "--file-kind": `var(--c-file-${kind})` } as CSSProperties}
      className="file-icon size-4 shrink-0"
    >
      <path className="icon-doc" d="M4.25 2.75h4.9l2.6 2.6v7.9h-7.5z" />
      <path className="icon-fold" d="M9.15 2.75v2.6h2.6" />
      <g className="icon-mark" strokeWidth="1.2">
        {FILE_MARKS[kind]}
      </g>
    </svg>
  );
}

/**
 * Discord のロゴ (設定 → 通知のカード見出しでプロバイダを名指しする唯一の場所)。
 * 出典: https://www.svgrepo.com/svg/353655/discord-icon (Simple Icons、viewBox 0 0 24 24)
 */
export function DiscordIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="size-4 shrink-0">
      <path d="M20.317 4.3698a19.7913 19.7913 0 0 0-4.8851-1.5152.0741.0741 0 0 0-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 0 0-.0785-.037 19.7363 19.7363 0 0 0-4.8852 1.515.0699.0699 0 0 0-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 0 0 .0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 0 0 .0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 0 0-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 0 1-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 0 1 .0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 0 1 .0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 0 1-.0066.1276 12.2986 12.2986 0 0 1-1.873.8914.0766.0766 0 0 0-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 0 0 .0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 0 0 .0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 0 0-.0312-.0286ZM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189Zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

/**
 * GitHub 同期で取り込んだスキルの出所。手元のスキルと同じ一覧に並ぶので、文字だけの同期元では見分けられない。
 * 出典: Octicons の mark-github (MIT、viewBox 0 0 16 16)
 */
export function GitHubIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="size-3 shrink-0">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/**
 * 警告の印 (通知の送信失敗)。色は呼び出し側の text-* に従う。
 * 文字の「⚠」はフォント差で字形と大きさが変わるため、他のアイコンと同じ図形で描く。
 */
export function WarningIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M6.95 2.9 1.55 12.4a1.2 1.2 0 0 0 1.05 1.85h10.8a1.2 1.2 0 0 0 1.05-1.85L9.05 2.9a1.2 1.2 0 0 0-2.1 0Z" />
      <path d="M8 6.35v3.1" />
      <circle cx="8" cy="11.6" r=".7" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * 入力欄の拡大。入力を広げる側 (矢印が外へ向かう) と、元の大きさへ戻す側 (内へ向かう) の対で使う。
 * 2 本の対角の矢印は 14px でも他のアイコンと混ざらない。
 */
export function ExpandIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M10 2h4v4" />
      <path d="M6 14H2v-4" />
      <path d="M14 2 9 7" />
      <path d="M2 14l5-5" />
    </svg>
  );
}

export function CollapseIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M2.5 9.5h4v4" />
      <path d="M13.5 6.5h-4v-4" />
      <path d="M9.5 6.5 14 2" />
      <path d="M2 14l4.5-4.5" />
    </svg>
  );
}

/**
 * 手動のコンテキスト圧縮。中央へ向かう上下の矢印で「短く畳む」ことを示す (意味は aria-label と
 * 確認が担う)。以前の案 (上下の線 + 矢印) は 14px で 6 本の線が塊になった。
 */
export function CompactIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M8 3v4" />
      <path d="M6 5 8 7l2-2" />
      <path d="M8 13v-4" />
      <path d="M6 11 8 9l2 2" />
    </svg>
  );
}

/** 文脈のリセット。上の会話を残したまま線で区切り、下から新しく始める (圧縮の向かい合う矢印と区別する) */
export function ResetContextIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <path d="M3 4.5h10" opacity="0.45" />
      <path d="M2 8h12" strokeDasharray="2 2" />
      <path d="M8 10.5v3" />
      <path d="M6.5 12h3" />
    </svg>
  );
}

/** 外部通信の承認カード。接続先を示す地球 */
export function GlobeIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.25 8h11.5" />
      <path d="M8 2.25c1.5 1.6 2.25 3.55 2.25 5.75S9.5 12.15 8 13.75C6.5 12.15 5.75 10.2 5.75 8S6.5 3.85 8 2.25z" />
    </svg>
  );
}

/** 接続の条件 (HTTPS / 443) を示す鍵 */
export function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3"
    >
      <rect x="3" y="7" width="10" height="6.5" rx="1.5" />
      <path d="M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7" />
    </svg>
  );
}

/** 承認済みの記録 */
export function ShieldCheckIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <path d="M8 2l4.75 2v3.75c0 2.9-1.95 5.35-4.75 6.25-2.8-.9-4.75-3.35-4.75-6.25V4z" />
      <path d="M5.9 8.1l1.5 1.5 2.9-3" />
    </svg>
  );
}

/** 拒否・未回答の記録 */
export function ShieldOffIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <path d="M8 2l4.75 2v3.75c0 2.9-1.95 5.35-4.75 6.25-2.8-.9-4.75-3.35-4.75-6.25V4z" />
      <path d="M6.25 6.25l3.5 3.5M9.75 6.25l-3.5 3.5" />
    </svg>
  );
}
