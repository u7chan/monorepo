import {
  formatFileSize,
  formatTimestamp,
  formatTimestampToMinute,
} from "../../utils/formatters"
import {
  dismissButtonClassName,
  primaryButtonClassName,
  rowActionButtonClassName,
  rowDangerActionButtonClassName,
  rowIconButtonClassName,
} from "../buttonStyles"
import { buildBrowseHref, buildEntryDownloadHref } from "../fileUrls"
import { DeleteIcon } from "../icons/DeleteIcon"
import { DownloadIcon } from "../icons/DownloadIcon"
import { EditIcon } from "../icons/EditIcon"
import { FileIcon } from "../icons/FileIcon"
import { FolderIcon } from "../icons/FolderIcon"
import { MoreIcon } from "../icons/MoreIcon"
import { MoveIcon } from "../icons/MoveIcon"
import { badgeClassName, fieldClassName } from "../uiStyles"
import {
  closeRenameFormScript,
  toggleRenameFormScript,
  toggleRowActionsScript,
} from "./clientActions"
import {
  actionsColumnClassName,
  modifiedColumnClassName,
  sizeColumnClassName,
} from "./columnStyles"
import { FormErrorMessage } from "./FormErrorMessage"
import type { BrowseEntry } from "./types"

interface FileRowProps {
  file: BrowseEntry
}

function deleteConfirmMessage(file: BrowseEntry): string {
  const target =
    file.type === "dir"
      ? `"${file.name}" and everything inside it`
      : `"${file.name}"`
  return `Delete ${target}? This cannot be undone.`
}

function EntryLink({ file }: FileRowProps) {
  const isDir = file.type === "dir"
  const encodedPath = encodeURIComponent(file.path)
  const fileHref = `/file?path=${encodedPath}`
  const href = isDir ? buildBrowseHref(file.path) : fileHref

  return (
    /* The `after` layer stretches the link over the whole row, so the row stays
       one click target while the keyboard and screen readers get a real link.
       A directory swaps the list root itself with `outerHTML`: the FileList
       partial carries the id, so `#file-list-container` stays unique. */
    <a
      href={href}
      hx-get={isDir ? `/browse?path=${encodedPath}` : fileHref}
      hx-target={isDir ? "#file-list-container" : "#file-viewer-container"}
      hx-swap="outerHTML"
      hx-push-url={href}
      className="break-all font-medium text-slate-700 group-hover:text-indigo-700 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-indigo-500 focus-visible:after:ring-inset"
    >
      {file.name}
      {isDir ? "/" : ""}
    </a>
  )
}

function RowActions({ file }: FileRowProps) {
  const downloadLabel = file.type === "dir" ? "Download as Zip" : "Download"
  const hasMoreActions = file.canMove || file.canRename || file.canDelete

  return (
    /* `contents` below `md` lets the action strip wrap to its own line of the
       row; from `md` the same nodes line up as the actions column. */
    <div className={`contents md:flex md:gap-1 ${actionsColumnClassName}`}>
      <a
        href={buildEntryDownloadHref(file)}
        download
        title={downloadLabel}
        aria-label={downloadLabel}
        className={`relative z-10 ${rowIconButtonClassName}`}
      >
        <DownloadIcon />
      </a>
      {!hasMoreActions && (
        /* Keeps the download icons in one column below `md`. */
        <span aria-hidden="true" className="w-10 shrink-0 md:hidden" />
      )}
      {hasMoreActions && (
        <button
          type="button"
          title="More actions"
          aria-label="More actions"
          aria-expanded="false"
          data-row-actions-button
          className={`peer relative z-10 md:hidden ${rowIconButtonClassName}`}
          hx-on:click={toggleRowActionsScript}
        >
          <MoreIcon />
        </button>
      )}
      {hasMoreActions && (
        <div className="relative z-10 hidden basis-full gap-1 peer-aria-expanded:flex md:flex md:basis-auto">
          {file.canMove && (
            <button
              type="button"
              title="Move"
              aria-label="Move"
              className={rowActionButtonClassName}
              hx-get={`/api/move/picker?source=${encodeURIComponent(file.path)}`}
              hx-target="#move-picker-container"
              hx-swap="innerHTML"
            >
              <MoveIcon />
              <span className="md:hidden">Move</span>
            </button>
          )}
          {file.canRename && (
            <button
              type="button"
              title="Rename"
              aria-label="Rename"
              aria-expanded="false"
              data-rename-button
              className={rowActionButtonClassName}
              hx-on:click={toggleRenameFormScript}
            >
              <EditIcon />
              <span className="md:hidden">Rename</span>
            </button>
          )}
          {file.canDelete && (
            <form
              hx-post="/api/delete"
              hx-target="#file-list-container"
              hx-swap="outerHTML"
              hx-confirm={deleteConfirmMessage(file)}
              className="flex flex-1 md:flex-none"
            >
              <input type="hidden" name="path" value={file.path} />
              <button
                type="submit"
                title="Delete"
                aria-label="Delete"
                className={rowDangerActionButtonClassName}
              >
                <DeleteIcon />
                <span className="md:hidden">Delete</span>
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  )
}

function RenameForm({ file }: FileRowProps) {
  return (
    <form
      data-rename-form
      data-inline-error-form
      hx-post="/api/rename"
      hx-target="#file-list-container"
      hx-swap="outerHTML"
      className="relative z-10 hidden px-4 pb-4"
    >
      <input type="hidden" name="path" value={file.path} />
      <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row">
        <input
          type="text"
          name="name"
          value={file.name}
          aria-label="New name"
          required
          className={`${fieldClassName} sm:max-w-sm`}
        />
        <div className="flex gap-2">
          <button type="submit" className={primaryButtonClassName}>
            Save
          </button>
          <button
            type="button"
            data-rename-cancel
            className={dismissButtonClassName}
            hx-on:click={closeRenameFormScript}
          >
            Cancel
          </button>
        </div>
      </div>
      <FormErrorMessage />
    </form>
  )
}

export function FileRow({ file }: FileRowProps) {
  const size = file.type === "file" ? formatFileSize(file.size || 0) : null
  const mtime = file.mtime ? new Date(file.mtime) : null
  const modified = mtime ? (
    <time datetime={mtime.toISOString()} title={formatTimestamp(mtime)}>
      {formatTimestampToMinute(mtime)}
    </time>
  ) : null

  return (
    <li
      data-file-row
      className="group relative transition-colors hover:bg-slate-100"
    >
      <div className="flex flex-wrap items-center gap-x-1 px-4 py-2 md:flex-nowrap md:gap-x-4 md:py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0 text-slate-400">
            {file.type === "dir" ? <FolderIcon /> : <FileIcon />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2">
              <EntryLink file={file} />
              {file.badge && (
                <span className={badgeClassName}>{file.badge}</span>
              )}
            </div>
            {(size || modified) && (
              <p className="text-xs text-slate-500 tabular-nums md:hidden">
                {size}
                {size && modified ? " · " : ""}
                {modified}
              </p>
            )}
          </div>
        </div>
        <div className={`text-sm text-slate-500 ${sizeColumnClassName}`}>
          {size}
        </div>
        <div className={`text-sm text-slate-500 ${modifiedColumnClassName}`}>
          {modified}
        </div>
        <RowActions file={file} />
      </div>
      {file.canRename && <RenameForm file={file} />}
    </li>
  )
}
