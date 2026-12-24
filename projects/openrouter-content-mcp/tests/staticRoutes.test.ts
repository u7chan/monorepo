import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { staticRoutes } from "../src/staticRoutes"

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  routes: staticRoutes,
  fetch: () => new Response(null, { status: 404 }),
})

afterAll(() => server.stop(true))

async function get(path: string, contentType: string) {
  const response = await fetch(new URL(path, server.url))
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe(contentType)
  return response
}

async function pngSize(source: Blob | Response) {
  const bytes = Buffer.from(await source.arrayBuffer())
  expect(bytes.toString("latin1", 1, 4)).toBe("PNG")
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
}

describe("アイコンと manifest", () => {
  test("ページから favicon・Apple touch icon・manifest をたどれる", async () => {
    const outdir = await mkdtemp(join(tmpdir(), "openrouter-content-mcp-"))
    try {
      // bun:test 内の HTML バンドルは参照先の解決に失敗するため、別プロセスを使う
      const result = Bun.spawnSync({
        cmd: [
          process.execPath,
          "build",
          "./src/client/index.html",
          "--outdir",
          outdir,
        ],
        cwd: join(import.meta.dir, ".."),
      })
      expect(result.exitCode, result.stderr.toString()).toBe(0)

      const page = pathToFileURL(join(outdir, "index.html"))
      const html = await Bun.file(page).text()
      const linked = (rel: string) => {
        const href = html.match(
          new RegExp(`<link\\b(?=[^>]*\\brel="${rel}")[^>]*\\bhref="([^"]+)"`),
        )?.[1]
        if (!href) throw new Error(`${rel} のリンクがない`)
        return Bun.file(new URL(href, page))
      }
      expect(await pngSize(linked("icon"))).toBe("32x32")
      expect(await pngSize(linked("apple-touch-icon"))).toBe("180x180")
      expect(await linked("manifest").json()).toMatchObject({
        name: "OpenRouter Content MCP",
      })
    } finally {
      await rm(outdir, { recursive: true })
    }
  })

  test("manifest は単独の画面で起動し、宣言どおりの大きさのアイコンを指す", async () => {
    const response = await get(
      "/manifest.webmanifest",
      "application/manifest+json",
    )
    const manifest = (await response.json()) as {
      icons: { src: string; sizes: string; purpose: string }[]
    }
    expect(manifest).toMatchObject({
      start_url: "/",
      scope: "/",
      display: "standalone",
    })
    expect(
      manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`),
    ).toEqual(["192x192 any", "512x512 any", "512x512 maskable"])
    for (const { src, sizes } of manifest.icons) {
      expect(await pngSize(await get(src, "image/png"))).toBe(sizes)
    }
  })

  test("/apple-touch-icon.png は 180px の PNG を返す", async () => {
    const response = await get("/apple-touch-icon.png", "image/png")
    expect(await pngSize(response)).toBe("180x180")
  })

  test("/favicon.ico は 16・32・48px を含む", async () => {
    const response = await get("/favicon.ico", "image/x-icon")
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.readUInt16LE(4)).toBe(3)
    expect([0, 1, 2].map((index) => bytes[6 + index * 16])).toEqual([
      16, 32, 48,
    ])
  })
})
