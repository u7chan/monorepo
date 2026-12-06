import { createContext, useContext, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useInvalidationEpoch } from "../../hooks/useInvalidationEpoch";
import {
  directChildName,
  resolveBareFileRef,
  resolveFileRefTarget,
  resolveLinkRefTarget,
  type FileRefTarget,
} from "../../lib/fileRef";
import type { FileRefOpenOutcome } from "../../lib/fileRefOpen";
import type { WorkFileMatch, WorkFolderIndex } from "../../lib/workFolderIndex";
import type { DownloadOutcome } from "../../lib/workspaceDownload";
import { FileDownloadButton } from "./FileDownloadButton";

/** 作業フォルダ直下の一覧と、そこにあるファイルのダウンロード。provider が渡さない面では何も変わらない */
export type WorkFolderFiles = {
  index: WorkFolderIndex;
  /** name は cwd 直下の実名。isCurrent は保存を始める直前に確かめる */
  download: (name: string, isCurrent: () => boolean) => Promise<DownloadOutcome>;
};

export type FileRefOpener = {
  /** インラインコードの字面を面の種別つきで解決する (参照でなければ null) */
  resolve: (text: string) => FileRefTarget | null;
  /** 裸名のコードスパンを cwd 直下の名前へ解決する。採るかどうかは一覧が決める */
  resolveBare?: (text: string) => string | null;
  /** Markdown リンクの href を解決する。規則が違う面 (スキル本文) は省略する (その面では横取りしない) */
  resolveLink?: (href: string) => FileRefTarget | null;
  /** 一覧とダウンロード。省略した面は裸名を採らず、アイコンも出さない */
  files?: WorkFolderFiles;
  /**
   * 実在を確認してから面を開く。origin は focus を戻す起点 (クリックした要素を渡す。
   * `document.activeElement` は当てにしない)。結果はクリック元が失敗理由を出すために返す。
   */
  open: (target: FileRefTarget, origin: HTMLElement | null) => Promise<FileRefOpenOutcome>;
};

const FileRefContext = createContext<FileRefOpener | null>(null);

export type FileRefProviderProps = {
  /** ワークスペース root の絶対パス (health.cwd)。未取得 ("") のときは絶対パスを解決しない */
  rootCwd: string;
  /** 選択中セッションの作業フォルダ (payload.cwd)。未確定 ("") のときは何も解決しない */
  cwd: string;
  onOpen: (target: FileRefTarget, origin: HTMLElement | null) => Promise<FileRefOpenOutcome>;
  /** 値は呼び出し側で安定させる (変わると全参照が再描画する) */
  files?: WorkFolderFiles;
  children: ReactNode;
};

/**
 * assistant 本文のインラインコードからファイル参照を開く導線の context。
 * value は cwd と callback だけで作り、要求 seq やパネル開閉を混ぜない (過去の本文を再描画させない)。
 */
export function FileRefProvider({ rootCwd, cwd, onOpen, files, children }: FileRefProviderProps) {
  const value = useMemo<FileRefOpener>(
    () => ({
      resolve: (text: string) => resolveFileRefTarget(text, rootCwd, cwd),
      resolveBare: (text: string) => resolveBareFileRef(text, rootCwd, cwd),
      resolveLink: (href: string) => resolveLinkRefTarget(href, rootCwd, cwd),
      files,
      open: onOpen,
    }),
    [rootCwd, cwd, onOpen, files],
  );
  return <FileRefContext.Provider value={value}>{children}</FileRefContext.Provider>;
}

/**
 * 解決規則が面ごとに違うとき (スキル本文の参照は skill dir 基準) に、解決関数ごと渡す。
 * 値は呼び出し側で memo する (本文の再描画を招かないため)。
 */
export function FileRefOpenerProvider({ value, children }: { value: FileRefOpener; children: ReactNode }) {
  return <FileRefContext.Provider value={value}>{children}</FileRefContext.Provider>;
}

const noSubscribe = () => () => undefined;

/** 自分の名前の候補だけを購読する。一覧が更新されても結果が同じなら再描画しない */
function useWorkFileMatch(files: WorkFolderFiles | undefined, name: string | null): WorkFileMatch | null {
  const read = () => (files === undefined || name === null ? null : files.index.match(name));
  return useSyncExternalStore(files === undefined ? noSubscribe : files.index.subscribe, read, read);
}

/**
 * クリック元が持つ「確認中 / 失敗」の状態。後着の応答を捨てる規則は、インラインコードとリンクで共通にする。
 */
function useFileRefAction(opener: FileRefOpener | null, target: FileRefTarget | null) {
  const [state, setState] = useState<"idle" | "checking" | "failed">("idle");
  const [failure, setFailure] = useState("");
  const clickRef = useRef(0);
  const open = (origin: HTMLElement) => {
    if (opener === null || target === null) return;
    const click = (clickRef.current += 1);
    setState("checking");
    setFailure("");
    void opener.open(target, origin).then((outcome) => {
      // 同じ参照を続けて押したときは、古い応答で新しい表示を戻さない
      if (click !== clickRef.current) return;
      setState(outcome.kind === "failed" ? "failed" : "idle");
      setFailure(outcome.kind === "failed" ? outcome.message : "");
    });
  };
  return { checking: state === "checking", failure, open };
}

/**
 * ダウンロードの実行中 / 失敗の状態。aria-busy は押下を止めないので、二重押しは ref で同期的に弾く。
 * 押した後に参照の解決先が変わった・unmount した結果は、UI を更新せず保存も始めない (世代で判定する)。
 */
function useFileDownloadAction(files: WorkFolderFiles | undefined, name: string | null) {
  const epoch = useInvalidationEpoch(name ?? "");
  const [state, setState] = useState<{ epoch: number; busy: boolean; failure: string } | null>(null);
  const runningEpochRef = useRef<number | null>(null);
  const start = () => {
    if (files === undefined || name === null) return;
    const started = epoch();
    if (runningEpochRef.current === started) return;
    runningEpochRef.current = started;
    setState({ epoch: started, busy: true, failure: "" });
    void files
      .download(name, () => epoch() === started)
      .then((outcome) => {
        if (runningEpochRef.current === started) runningEpochRef.current = null;
        if (epoch() !== started) return;
        setState({ epoch: started, busy: false, failure: outcome.kind === "failed" ? outcome.message : "" });
      });
  };
  const shown = state?.epoch === epoch() ? state : null;
  return { busy: shown?.busy === true, failure: shown?.failure ?? "", start };
}

/**
 * 候補が一覧にあるときは、リンクの開き先を字面ではなく一覧の実名にする (名前の正規化がずれても、
 * リンクとアイコンが別のファイルを指さないため)。候補が無いときは字面の解決結果のまま。
 */
function withMatchedName(target: FileRefTarget | null, match: WorkFileMatch | null): FileRefTarget | null {
  return target !== null && match !== null ? { kind: "work", path: match.name } : target;
}

/** 参照にならない字面と provider の外 (設定ページの再利用など) はインラインコードにする */
export function InlineFileRef({ text }: { text: string }) {
  const opener = useContext(FileRefContext);
  const files = opener?.files;
  const written = opener === null ? null : opener.resolve(text);
  // 裸名は字句判定だけでは採らず、一覧に候補があるときだけリンクにする
  const bare = written === null && files !== undefined ? (opener?.resolveBare?.(text) ?? null) : null;
  const directName = written === null ? bare : directChildName(written);
  const match = useWorkFileMatch(files, directName);
  const target: FileRefTarget | null =
    written === null ? (match === null ? null : { kind: "work", path: match.name }) : withMatchedName(written, match);
  const action = useFileRefAction(opener, target);
  const download = useFileDownloadAction(files, match?.name ?? null);
  if (opener === null || target === null) return <code>{text}</code>;
  const failure = action.failure === "" ? download.failure : action.failure;
  const chip = (
    <button
      type="button"
      className="md-fileref"
      title={target.kind === "skill" ? "スキルで開く" : "作業フォルダで開く"}
      aria-busy={action.checking}
      onClick={(event) => action.open(event.currentTarget)}
    >
      <code>{text}</code>
    </button>
  );
  return (
    // 参照とその失敗理由を 1 つの span にまとめる (段落の中で理由が別の参照に属して見えないようにする)
    <span>
      {match?.download === true ? (
        <WithDownload name={match.name} download={download}>
          {chip}
        </WithDownload>
      ) : (
        chip
      )}
      {failure === "" ? null : <span className="md-fileref-note">{failure}</span>}
    </span>
  );
}

/**
 * 名前とアイコンを 1 つの塊にして、折り返しで別の行に離れないようにする。atomic inline の前後は常に
 * 折り返せるため、U+2060 などの結合文字では止められない。
 */
function WithDownload({
  name,
  download,
  children,
}: {
  name: string;
  download: { busy: boolean; start: () => void };
  children: ReactNode;
}) {
  return (
    <span className="md-filepair">
      {children}
      <FileDownloadButton name={name} busy={download.busy} onClick={download.start} />
    </span>
  );
}

/**
 * 作業フォルダ / スキルのファイルを指す Markdown リンクを、インラインコードと同じ導線で開く。
 * 解決できない href はリンクのままにする (一般の相対 Web リンクを横取りしないため)。
 */
export function MarkdownLink({ href, title, children }: { href: string; title?: string; children: ReactNode }) {
  const opener = useContext(FileRefContext);
  const files = opener?.files;
  const written = opener?.resolveLink?.(href) ?? null;
  const match = useWorkFileMatch(files, written === null ? null : directChildName(written));
  const target = withMatchedName(written, match);
  const action = useFileRefAction(opener, target);
  const download = useFileDownloadAction(files, match?.name ?? null);
  if (target === null) {
    return (
      <a href={href} title={title} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  }
  const failure = action.failure === "" ? download.failure : action.failure;
  const link = (
    <a
      href={href}
      title={title ?? (target.kind === "skill" ? "スキルで開く" : "作業フォルダで開く")}
      className="md-filelink"
      aria-busy={action.checking}
      onClick={(event) => {
        // href の遷移先はアプリ origin の 404 になる (拡張子つきのパスは SPA へフォールバックしない)
        event.preventDefault();
        action.open(event.currentTarget);
      }}
    >
      {children}
    </a>
  );
  return (
    // 理由をリンクの近くへ添えるため、リンクと同じインラインに包む
    <span>
      {match?.download === true ? (
        <WithDownload name={match.name} download={download}>
          {link}
        </WithDownload>
      ) : (
        link
      )}
      {failure === "" ? null : <span className="md-fileref-note">{failure}</span>}
    </span>
  );
}
