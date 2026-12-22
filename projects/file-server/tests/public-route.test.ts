import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { createTestApp } from "./helpers/createTestApp"

const UPLOAD_DIR = "./tmp-test-public-route"
const AUTH_DIR = path.join(UPLOAD_DIR, ".auth")
let app: Awaited<ReturnType<typeof createTestApp>>

beforeEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
  app = await createTestApp({ uploadDir: UPLOAD_DIR })
})

afterEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
})

describe("GET /public/*", () => {
  it("serves a text file without authentication", async () => {
    await writeFile(
      path.join(UPLOAD_DIR, "public", "hello.txt"),
      "Hello Public!",
    )

    const res = await app.request(
      new Request("http://localhost/public/hello.txt"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/plain")
    expect(await res.text()).toBe("Hello Public!")
  })

  it("serves a PNG image", async () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await writeFile(path.join(UPLOAD_DIR, "public", "image.png"), pngHeader)

    const res = await app.request(
      new Request("http://localhost/public/image.png"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("image/png")
  })

  it("serves a PDF file", async () => {
    await writeFile(path.join(UPLOAD_DIR, "public", "doc.pdf"), "%PDF-1.4")

    const res = await app.request(
      new Request("http://localhost/public/doc.pdf"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/pdf")
  })

  it("serves a file in a subdirectory", async () => {
    await mkdir(path.join(UPLOAD_DIR, "public", "sub"), { recursive: true })
    await writeFile(
      path.join(UPLOAD_DIR, "public", "sub", "nested.txt"),
      "Nested content",
    )

    const res = await app.request(
      new Request("http://localhost/public/sub/nested.txt"),
    )

    expect(res.status).toBe(200)
    expect(await res.text()).toBe("Nested content")
  })

  it("returns 404 for missing file", async () => {
    const res = await app.request(
      new Request("http://localhost/public/nonexistent.txt"),
    )

    expect(res.status).toBe(404)
    const body = (await res.json()) as {
      success: boolean
      error: { name: string }
    }
    expect(body.success).toBe(false)
    expect(body.error.name).toBe("NotFound")
  })

  it("returns 404 when path is empty", async () => {
    const res = await app.request(new Request("http://localhost/public/"))

    expect(res.status).toBe(404)
  })

  it("blocks Windows-style path traversal attempt", async () => {
    // Windows backslash traversal: handler normalizes ..\ to detect traversal
    const res = await app.request(
      new Request("http://localhost/public/..\\..\\etc\\passwd"),
    )

    // Hono or handler blocks this (403 or 404 — either is acceptable; the file is not served)
    expect(res.status).not.toBe(200)
  })

  it("serves an HTML file", async () => {
    await writeFile(
      path.join(UPLOAD_DIR, "public", "page.html"),
      "<html><body>こんにちは</body></html>",
    )

    const res = await app.request(
      new Request("http://localhost/public/page.html"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(await res.text()).toContain("こんにちは")
  })

  it("serves an HTM file", async () => {
    await writeFile(
      path.join(UPLOAD_DIR, "public", "page.htm"),
      "<html></html>",
    )

    const res = await app.request(
      new Request("http://localhost/public/page.htm"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
  })

  it("serves an SVG file", async () => {
    await writeFile(
      path.join(UPLOAD_DIR, "public", "image.svg"),
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
    )

    const res = await app.request(
      new Request("http://localhost/public/image.svg"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8")
  })

  it("serves an XHTML file", async () => {
    await writeFile(
      path.join(UPLOAD_DIR, "public", "page.xhtml"),
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"/>',
    )

    const res = await app.request(
      new Request("http://localhost/public/page.xhtml"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe(
      "application/xhtml+xml; charset=utf-8",
    )
  })

  it("serves HTML in a subdirectory with encoded path", async () => {
    await mkdir(path.join(UPLOAD_DIR, "public", "sub dir"), { recursive: true })
    await writeFile(
      path.join(UPLOAD_DIR, "public", "sub dir", "page.html"),
      "<html></html>",
    )

    const res = await app.request(
      new Request("http://localhost/public/sub%20dir/page.html"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
  })

  it.each([
    "100%.txt",
    "a%20b.txt",
    "x%2Fy.txt",
    "c#.txt",
    "what?.txt",
    "a&b.txt",
    "a+b.txt",
    "日本語 100%.txt",
  ])("serves %p by its percent-encoded name", async (name) => {
    await mkdir(path.join(UPLOAD_DIR, "public", "50%"), { recursive: true })
    await writeFile(path.join(UPLOAD_DIR, "public", "50%", name), name)

    const res = await app.request(
      new Request(`http://localhost/public/50%25/${encodeURIComponent(name)}`),
    )

    expect(res.status).toBe(200)
    expect(await res.text()).toBe(name)
  })

  it("returns each file's own content when the decoded name also exists", async () => {
    await writeFile(path.join(UPLOAD_DIR, "public", "a b.txt"), "space")
    await writeFile(path.join(UPLOAD_DIR, "public", "a%20b.txt"), "percent")

    const space = await app.request(
      new Request("http://localhost/public/a%20b.txt"),
    )
    const percent = await app.request(
      new Request("http://localhost/public/a%2520b.txt"),
    )

    expect(await space.text()).toBe("space")
    expect(await percent.text()).toBe("percent")
  })

  it.each([
    "%2e%2e%2fprivate%2fsecret.txt",
    "..%2fprivate%2fsecret.txt",
    "%2e%2e%5cprivate%5csecret.txt",
    "sub%2f..%2f..%2fprivate%2fsecret.txt",
    "secret%00.txt",
    "%/%2e%2e%2f%2e%2e%2fprivate%2fsecret.txt",
    "%FF%2f..%2f..%2fprivate%2fsecret.txt",
  ])("rejects the encoded path %p", async (encodedPath) => {
    await writeFile(path.join(UPLOAD_DIR, "private", "secret.txt"), "secret")

    const res = await app.request(
      new Request(`http://localhost/public/${encodedPath}`),
    )

    expect(res.status).toBe(403)
  })

  it.each(["100%.txt", "50%/in.txt", "100%ab.txt", "日本語 100%.txt"])(
    "serves %p when the URL leaves % unescaped",
    async (name) => {
      const filePath = path.join(UPLOAD_DIR, "public", name)
      await mkdir(path.dirname(filePath), { recursive: true })
      await writeFile(filePath, name)

      const res = await app.request(
        new Request(`http://localhost/public/${name}`),
      )

      expect(res.status).toBe(200)
      expect(await res.text()).toBe(name)
    },
  )

  it("returns 404 for an undecodable escape that names no file", async () => {
    const res = await app.request(
      new Request("http://localhost/public/%FF.txt"),
    )

    expect(res.status).toBe(404)
  })

  it("does not decode a double-encoded traversal", async () => {
    await writeFile(path.join(UPLOAD_DIR, "private", "secret.txt"), "secret")

    const res = await app.request(
      new Request(
        "http://localhost/public/%252e%252e%252fprivate%252fsecret.txt",
      ),
    )

    expect(res.status).toBe(404)
  })

  it("does not add charset to binary content types", async () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await writeFile(path.join(UPLOAD_DIR, "public", "binary.png"), pngHeader)

    const res = await app.request(
      new Request("http://localhost/public/binary.png"),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("image/png")
  })

  it("returns 404 when path is a directory", async () => {
    await mkdir(path.join(UPLOAD_DIR, "public", "mydir"), { recursive: true })

    const res = await app.request(new Request("http://localhost/public/mydir"))

    expect(res.status).toBe(404)
  })

  it("is accessible without a session cookie when auth is enabled", async () => {
    app = await createTestApp({
      uploadDir: UPLOAD_DIR,
      authDir: AUTH_DIR,
      sessionSecret: "0123456789abcdef0123456789abcdef",
      initialAdminPassword: "test-admin-pass",
    })

    await writeFile(
      path.join(UPLOAD_DIR, "public", "open.txt"),
      "public content",
    )

    const res = await app.request(
      new Request("http://localhost/public/open.txt"),
    )

    expect(res.status).toBe(200)
    expect(await res.text()).toBe("public content")
  })
})
