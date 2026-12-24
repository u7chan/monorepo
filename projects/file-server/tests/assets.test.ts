import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { rm } from "node:fs/promises"
import path from "node:path"
import { createTestApp } from "./helpers/createTestApp"

const UPLOAD_DIR = "./tmp-test-assets"
let app: Awaited<ReturnType<typeof createTestApp>>

beforeEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
  app = await createTestApp({
    uploadDir: UPLOAD_DIR,
    authDir: path.join(UPLOAD_DIR, ".auth"),
    sessionSecret: "0123456789abcdef0123456789abcdef",
    initialAdminPassword: "test-admin-pass",
  })
})

afterEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
})

describe("favicon and PWA assets without a session cookie", () => {
  it.each([
    ["/favicon.ico", "image/x-icon"],
    ["/favicon.svg", "image/svg+xml"],
  ])("serves %s as %s", async (url, type) => {
    const res = await app.request(url)

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe(type)
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  it("serves a 180px apple touch icon", async () => {
    expect(await fetchPngSize("/apple-touch-icon.png")).toBe("180x180")
  })

  it("serves a manifest whose icons match their declared sizes", async () => {
    const res = await app.request("/manifest.webmanifest")

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("application/manifest+json")
    expect(res.headers.get("cache-control")).toBe("no-cache")

    const manifest = (await res.json()) as {
      display: string
      start_url: string
      icons: { src: string; sizes: string; purpose: string }[]
    }
    expect(manifest.display).toBe("standalone")
    expect(manifest.start_url).toBe("/")
    expect(manifest.icons.map((icon) => icon.purpose)).toContain("maskable")
    for (const icon of manifest.icons) {
      expect(await fetchPngSize(icon.src)).toBe(icon.sizes)
    }
  })

  it("links only to assets that the login page can load", async () => {
    const html = await (await app.request("/login")).text()
    const hrefs = [
      ...html.matchAll(
        /<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g,
      ),
    ].map((match) => match[1])

    expect(hrefs).toHaveLength(4)
    for (const href of hrefs) {
      expect((await app.request(href)).status).toBe(200)
    }
  })
})

async function fetchPngSize(url: string): Promise<string> {
  const res = await app.request(url)
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("image/png")
  const bytes = Buffer.from(await res.arrayBuffer())
  expect(bytes.toString("latin1", 1, 4)).toBe("PNG")
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
}
