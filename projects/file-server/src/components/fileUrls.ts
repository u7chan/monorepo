import type { BrowseEntry } from "./file-list/types"

export function buildBrowseHref(path: string): string {
  return path ? `/?path=${encodeURIComponent(path)}` : "/"
}

/**
 * Why not link to `/file?path=`: a plain navigation there redirects to the
 * parent list and drops the file, so a new tab or a reload would not show it.
 * `modalScript` opens the viewer for `open` on page load and on Back / Forward.
 */
export function buildViewerHref(path: string): string {
  const parentPath = path.split("/").slice(0, -1).join("/")
  return `/?path=${encodeURIComponent(parentPath)}&open=${encodeURIComponent(path)}`
}

export function buildFileDownloadHref(path: string): string {
  return `/file/download?path=${encodeURIComponent(path)}`
}

export function buildArchiveHref(path: string): string {
  return `/file/archive?path=${encodeURIComponent(path)}`
}

export function buildEntryDownloadHref(entry: BrowseEntry): string {
  return entry.type === "dir"
    ? buildArchiveHref(entry.path)
    : buildFileDownloadHref(entry.path)
}
