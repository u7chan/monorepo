import { fileDownloadUrl, getFileDownloadCheck } from "../api/files";
import { startArchiveDownload } from "../lib/archive";
import { createWorkspaceDownloader } from "../lib/workspaceDownload";

/** 本文の参照とプレビューのパス行で 1 つを共有する。同じパスの二重実行を面をまたいで弾くため */
export const workspaceDownloader = createWorkspaceDownloader({
  check: getFileDownloadCheck,
  start: (fetchPath, name) => startArchiveDownload(fileDownloadUrl(fetchPath), name),
});
