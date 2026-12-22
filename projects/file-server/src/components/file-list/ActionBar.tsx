import { toggleButtonIdleClassName } from "../buttonStyles"
import { buildArchiveHref } from "../fileUrls"
import { DownloadIcon } from "../icons/DownloadIcon"
import { FileIcon } from "../icons/FileIcon"
import { FolderIcon } from "../icons/FolderIcon"
import { UploadIcon } from "../icons/UploadIcon"
import { openUploadDialogScript, toggleCreateFormScript } from "./clientActions"

interface ActionBarProps {
  canCreate: boolean
  canUpload: boolean
  archivePath?: string
}

export function ActionBar({
  canCreate,
  canUpload,
  archivePath,
}: ActionBarProps) {
  if (!canCreate && !canUpload && !archivePath) {
    return null
  }

  return (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap lg:shrink-0">
      {canUpload && (
        <button
          type="button"
          className={toggleButtonIdleClassName}
          hx-on:click={openUploadDialogScript}
        >
          <UploadIcon />
          Upload
        </button>
      )}
      {canCreate && (
        <button
          id="new-file-button"
          type="button"
          aria-pressed="false"
          className={toggleButtonIdleClassName}
          hx-on:click={toggleCreateFormScript(
            "new-file-form",
            "new-folder-form",
            "new-folder-button",
          )}
        >
          <FileIcon />
          New File
        </button>
      )}
      {canCreate && (
        <button
          id="new-folder-button"
          type="button"
          aria-pressed="false"
          className={toggleButtonIdleClassName}
          hx-on:click={toggleCreateFormScript(
            "new-folder-form",
            "new-file-form",
            "new-file-button",
          )}
        >
          <FolderIcon />
          New Folder
        </button>
      )}
      {archivePath && (
        <a
          href={buildArchiveHref(archivePath)}
          className={`${toggleButtonIdleClassName} no-underline only:col-span-2`}
        >
          <DownloadIcon />
          Download Zip
        </a>
      )}
    </div>
  )
}
