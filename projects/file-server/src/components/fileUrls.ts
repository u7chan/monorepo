import type { BrowseEntry } from "./file-list/types"

export function buildBrowseHref(path: string): string {
  return path ? `/?path=${encodeURIComponent(path)}` : "/"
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
