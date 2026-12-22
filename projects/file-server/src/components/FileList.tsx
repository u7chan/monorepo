import type { FC } from "hono/jsx"
import { ActionBar } from "./file-list/ActionBar"
import { Breadcrumbs } from "./file-list/Breadcrumbs"
import { CreateEntryForms } from "./file-list/CreateEntryForms"
import { DropUploadForm } from "./file-list/DropUploadForm"
import { FileEntries } from "./file-list/FileEntries"
import type { BrowseViewModel } from "./file-list/types"
import { buildBrowseHref } from "./fileUrls"

interface FileListProps {
  view: BrowseViewModel
}

export type { FileItem } from "./file-list/types"

export const FileList: FC<FileListProps> = ({ view }) => {
  const currentPath = view.breadcrumbs.at(-1)?.path ?? ""

  return (
    /* This root is the only element carrying `#file-list-container`. Controls
       that refresh the list must swap it with `hx-swap="outerHTML"`, so the
       replacement brings the id with it and the document keeps exactly one. */
    <div
      id="file-list-container"
      data-browse-href={buildBrowseHref(currentPath)}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Kept out of the scrolling area so the header, breadcrumbs and actions
          stay visible while the file list scrolls. */}
      <div className="shrink-0 space-y-3 pb-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <Breadcrumbs breadcrumbs={view.breadcrumbs} />
          <ActionBar
            canCreate={view.canCreate}
            canUpload={view.canUpload}
            archivePath={view.archivePath}
          />
        </div>
        <CreateEntryForms folderPath={view.actionPath} />
        <DropUploadForm requestPath={view.actionPath} />
      </div>
      <FileEntries files={view.entries} canUpload={view.canUpload} />
    </div>
  )
}
