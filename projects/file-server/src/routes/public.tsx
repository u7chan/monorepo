import { readFile, stat } from "node:fs/promises"
import * as path from "node:path"
import { Hono } from "hono"
import type { AppBindings } from "../types"
import { decodeVirtualPath } from "../utils/fileRouteUtils"
import { resolveResponseMimeType } from "../utils/mimeType"
import { isNodeErrorCode } from "../utils/nodeError"
import { isPathTraversal } from "../utils/pathTraversal"
import {
  errorResponse,
  forbiddenResponse,
  getUploadDir,
} from "../utils/requestUtils"

const publicRoutes = new Hono<AppBindings>()

publicRoutes.get("/*", async (c) => {
  const baseDir = getUploadDir(c)

  const publicPath = decodeVirtualPath(c.req.path.replace(/^\/public\/?/, ""))

  if (publicPath === "") {
    return errorResponse(c, "NotFound", "File not found", 404)
  }

  if (publicPath === null || isPathTraversal(publicPath)) {
    return forbiddenResponse(c)
  }

  const resolvedPath = path.join(baseDir, "public", publicPath)
  const responseMimeType = resolveResponseMimeType(resolvedPath)

  try {
    const fileStat = await stat(resolvedPath)
    if (!fileStat.isFile()) {
      return errorResponse(c, "NotFound", "File not found", 404)
    }

    const content = await readFile(resolvedPath)
    return new Response(content, {
      headers: { "Content-Type": responseMimeType },
    })
  } catch (err: unknown) {
    if (isNodeErrorCode(err, "ENOENT")) {
      return errorResponse(c, "NotFound", "File not found", 404)
    }
    throw err
  }
})

export default publicRoutes
