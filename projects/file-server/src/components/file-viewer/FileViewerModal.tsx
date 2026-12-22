import type { Child, FC } from "hono/jsx"
import {
  dismissIconButtonClassName,
  secondaryIconButtonClassName,
} from "../buttonStyles"
import { buildFileDownloadHref, buildViewerHref } from "../fileUrls"
import { CloseIcon } from "../icons/CloseIcon"
import { CopyIcon } from "../icons/CopyIcon"
import { DownloadIcon } from "../icons/DownloadIcon"
import { EditIcon } from "../icons/EditIcon"
import { ExternalLinkIcon } from "../icons/ExternalLinkIcon"
import { PreviewIcon } from "../icons/PreviewIcon"
import { modalSurfaceClassName, verticalDividerClassName } from "../uiStyles"
import { closeViewerScript } from "./clientActions"

interface FileViewerModalProps {
  fileName?: string
  path?: string
  publicUrl?: string
  previewUrl?: string
  isEditing?: boolean
  showEdit?: boolean
  showCopy?: boolean
  layout?: "default" | "pdf"
  children: Child
}

export const FileViewerModal: FC<FileViewerModalProps> = ({
  fileName,
  path,
  publicUrl,
  previewUrl,
  isEditing = false,
  showEdit = false,
  showCopy = false,
  layout = "default",
  children,
}) => {
  const encodedPath = path ? encodeURIComponent(path) : ""

  const downloadButton = path ? (
    <a
      href={buildFileDownloadHref(path)}
      download={fileName || true}
      title="Download"
      aria-label="Download"
      className={secondaryIconButtonClassName}
    >
      <DownloadIcon />
    </a>
  ) : null

  const previewButton = previewUrl ? (
    <a
      href={previewUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="Preview"
      aria-label="Preview"
      className={secondaryIconButtonClassName}
    >
      <PreviewIcon />
    </a>
  ) : null

  const publicUrlButton = publicUrl ? (
    <a
      href={publicUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="Open public URL"
      aria-label="Open public URL"
      className={secondaryIconButtonClassName}
    >
      <ExternalLinkIcon />
    </a>
  ) : null

  const editButton =
    path && !isEditing && showEdit ? (
      <button
        type="button"
        title="Edit"
        aria-label="Edit"
        hx-get={`/file?path=${encodedPath}&edit=true`}
        hx-target="#file-viewer-container"
        hx-swap="outerHTML"
        className={secondaryIconButtonClassName}
      >
        <EditIcon />
      </button>
    ) : null

  const copyButton = showCopy ? (
    <button
      type="button"
      id="file-viewer-copy-button"
      title="Copy all"
      aria-label="Copy all"
      onclick="copyFileContent()"
      className={secondaryIconButtonClassName}
    >
      <CopyIcon />
    </button>
  ) : null

  const closeButton = (
    <button
      type="button"
      title="Close"
      aria-label="Close"
      hx-on:click={closeViewerScript}
      className={dismissIconButtonClassName}
    >
      <CloseIcon />
    </button>
  )

  const hasToolbarActions = Boolean(
    downloadButton ||
      previewButton ||
      publicUrlButton ||
      copyButton ||
      editButton,
  )

  const panelClassName =
    layout === "pdf"
      ? `${modalSurfaceClassName} modal-enter flex h-[92dvh] max-h-[92dvh] w-full max-w-6xl flex-col overflow-hidden outline-none`
      : `${modalSurfaceClassName} modal-enter flex max-h-[88dvh] w-full max-w-4xl flex-col overflow-hidden outline-none sm:max-h-[80dvh]`

  return (
    <div id="file-viewer-container">
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
        hx-on:click={closeViewerScript}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={fileName}
          tabindex={-1}
          data-viewer-href={path ? buildViewerHref(path) : undefined}
          className={panelClassName}
          hx-on:click="event.stopPropagation();"
        >
          {/* Below `sm` the actions wrap to a second line: beside them the
              title would be cut down to a few characters. */}
          <div className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 px-4 py-3 sm:flex-nowrap sm:px-5">
            <h2
              title={fileName}
              className="min-w-0 flex-1 truncate text-base font-semibold text-slate-900"
            >
              {fileName}
            </h2>
            {/* Why not `gap-1`: it leaves 4px between the rings, less than the
                8px inset around each 16px icon, so the group reads as one
                cramped strip. */}
            {hasToolbarActions && (
              <div className="order-last flex basis-full items-center gap-2 sm:order-none sm:shrink-0 sm:basis-auto">
                {downloadButton}
                {previewButton}
                {publicUrlButton}
                {copyButton}
                {editButton}
              </div>
            )}
            {/* Actions and dismissal are different roles: keep one hairline
                between them instead of relying on tone alone. */}
            {hasToolbarActions && (
              <span
                aria-hidden="true"
                className={`${verticalDividerClassName} hidden sm:block`}
              />
            )}
            {closeButton}
          </div>
          <div
            className={
              layout === "pdf"
                ? "flex min-h-0 flex-1 flex-col p-4"
                : "flex min-h-0 flex-1 flex-col p-4 sm:p-5"
            }
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}
