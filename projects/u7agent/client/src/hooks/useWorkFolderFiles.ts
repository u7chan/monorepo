import { useEffect, useMemo, useRef, useState } from "react";
import { getFiles } from "../api/files";
import type { WorkFolderFiles } from "../components/markdown/FileRefLink";
import { FILE_TREE_ROOT, fileTreeFetchPath } from "../lib/fileTree";
import { createWorkFolderIndex } from "../lib/workFolderIndex";
import { workspaceDownloader } from "./workspaceDownloader";

type Options = {
  /** 選択中セッションの作業フォルダ (payload.cwd) */
  cwd: string;
  sessionId: string;
  /** run が終わった回数 (ChatState.runEndSeq) */
  runEndSeq: number;
  /** 会話の切替で進む世代。切替をまたいだ一覧の応答とダウンロードを捨てる */
  selectionSeq: () => number;
  excludeNames: readonly string[];
};

/**
 * チャット本文の参照が使う、作業フォルダ直下の一覧とダウンロード。右パネルのツリーとは別に持つ
 * (パネルは閉じると未マウントで、本文はそれと無関係に描画されるため)。
 */
export function useWorkFolderFiles({
  cwd,
  sessionId,
  runEndSeq,
  selectionSeq,
  excludeNames,
}: Options): WorkFolderFiles {
  const selectionSeqRef = useRef(selectionSeq);
  selectionSeqRef.current = selectionSeq;
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const [index] = useState(() =>
    createWorkFolderIndex({
      list: (workFolder) => getFiles(fileTreeFetchPath(workFolder, FILE_TREE_ROOT)),
      selectionSeq: () => selectionSeqRef.current(),
    }),
  );
  // cwd が同じでも会話が替われば取り直す (cwd は payload の適用で更新され、同じ cwd への切替では変わらない)
  useEffect(() => index.refresh(cwd), [index, cwd, sessionId, runEndSeq]);
  useEffect(() => index.setExcludeNames(excludeNames), [index, excludeNames]);
  return useMemo(
    () => ({
      index,
      download: (name, isCurrent) => {
        const seq = selectionSeqRef.current();
        return workspaceDownloader.download(
          fileTreeFetchPath(cwdRef.current, name),
          () => isCurrent() && selectionSeqRef.current() === seq,
        );
      },
    }),
    [index],
  );
}
