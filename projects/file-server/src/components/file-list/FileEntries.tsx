import { UploadIcon } from "../icons/UploadIcon"
import {
  dropZoneDragLeaveScript,
  dropZoneDragOverScript,
  dropZoneDropScript,
  openUploadDialogScript,
} from "./clientActions"
import {
  actionsColumnClassName,
  modifiedColumnClassName,
  sizeColumnClassName,
} from "./columnStyles"
import { FileRow } from "./FileRow"
import type { BrowseEntry } from "./types"

interface FileEntriesProps {
  files: BrowseEntry[]
  canUpload: boolean
}

const uploadHintClassName =
  "cursor-pointer text-slate-500 transition-colors hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-inset"

function EmptyState({ canUpload }: { canUpload: boolean }) {
  if (!canUpload) {
    return (
      <p className="px-4 py-14 text-center text-slate-500">
        This directory is empty.
      </p>
    )
  }

  return (
    <button
      type="button"
      className={`flex flex-1 flex-col items-center justify-center gap-2 rounded-xl px-4 py-14 ${uploadHintClassName}`}
      hx-on:click={openUploadDialogScript}
    >
      <UploadIcon size={40} />
      Drop files here or click to upload
    </button>
  )
}

/** Hidden from assistive tech: the rows are list items, not table cells, so the
 * labels would be read once without being tied to any value. */
function ColumnHeader() {
  return (
    <div
      aria-hidden="true"
      className="sticky top-0 z-20 hidden shrink-0 items-center gap-x-4 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-500 md:flex"
    >
      <span className="min-w-0 flex-1">Name</span>
      <span className={sizeColumnClassName}>Size</span>
      <span className={modifiedColumnClassName}>Modified</span>
      <span className={actionsColumnClassName} />
    </div>
  )
}

export function FileEntries({ files, canUpload }: FileEntriesProps) {
  return (
    <div
      id="file-drop-zone"
      className="isolate flex min-h-0 flex-1 flex-col overflow-y-auto rounded-xl bg-white ring-1 ring-slate-200 transition-[box-shadow,background-color] data-[dragging]:bg-indigo-50 data-[dragging]:ring-2 data-[dragging]:ring-indigo-400"
      hx-on:dragover={canUpload ? dropZoneDragOverScript : undefined}
      hx-on:dragleave={canUpload ? dropZoneDragLeaveScript : undefined}
      hx-on:drop={canUpload ? dropZoneDropScript : undefined}
    >
      {files.length === 0 ? (
        <EmptyState canUpload={canUpload} />
      ) : (
        <>
          <ColumnHeader />
          <ul className="list-none divide-y divide-slate-200 border-b border-slate-200 p-0">
            {files.map((file) => (
              <FileRow key={file.path} file={file} />
            ))}
          </ul>
          {canUpload && (
            <button
              type="button"
              className={`mt-auto shrink-0 px-4 py-4 text-xs ${uploadHintClassName}`}
              hx-on:click={openUploadDialogScript}
            >
              Drop files here or click to upload
            </button>
          )}
        </>
      )}
    </div>
  )
}
