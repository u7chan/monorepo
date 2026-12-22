import type { Context } from "hono"
import { FileList } from "../components/FileList"
import { buildBrowseHref } from "../components/fileUrls"
import type { AppBindings } from "../types"
import { resolveBrowseView } from "./browseContext"
import {
  errorResponse,
  forbiddenResponse,
  getUser,
  isHtmxRequest,
} from "./requestUtils"
import { toBrowseLocation } from "./virtualPath"

export async function renderFileListResponse(
  c: Context<AppBindings>,
  baseDir: string,
  virtualPath: string,
) {
  const user = getUser(c)
  const browsePath = toBrowseLocation(user, virtualPath)
  const result = await resolveBrowseView(baseDir, user, browsePath)

  if (result.kind !== "view") {
    return forbiddenResponse(c)
  }

  if (isHtmxRequest(c)) {
    return c.html(<FileList view={result.view} />)
  }

  return c.redirect(buildBrowseHref(browsePath), 301)
}

export function alreadyExistsResponse(c: Context<AppBindings>, name: string) {
  return errorResponse(c, "AlreadyExists", `"${name}" already exists.`, 400)
}
