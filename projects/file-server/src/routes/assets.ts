import path from "node:path"
import { Hono } from "hono"
import type { AppBindings } from "../types"

const ASSETS_DIR = path.join(import.meta.dir, "../assets")
const ICON_CACHE_CONTROL = "public, max-age=86400"

const assets = [
  {
    url: "/manifest.webmanifest",
    file: "manifest.webmanifest",
    type: "application/manifest+json",
    cacheControl: "no-cache",
  },
  { url: "/favicon.ico", file: "favicon.ico", type: "image/x-icon" },
  { url: "/favicon.svg", file: "favicon.svg", type: "image/svg+xml" },
  {
    url: "/apple-touch-icon.png",
    file: "apple-touch-icon.png",
    type: "image/png",
  },
  { url: "/icons/icon-192.png", file: "icon-192.png", type: "image/png" },
  { url: "/icons/icon-512.png", file: "icon-512.png", type: "image/png" },
  {
    url: "/icons/icon-maskable-512.png",
    file: "icon-maskable-512.png",
    type: "image/png",
  },
]

const assetRoutes = new Hono<AppBindings>()

for (const { url, file, type, cacheControl = ICON_CACHE_CONTROL } of assets) {
  assetRoutes.get(url, async (c) =>
    c.body(await Bun.file(path.join(ASSETS_DIR, file)).arrayBuffer(), 200, {
      "Content-Type": type,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    }),
  )
}

export default assetRoutes
