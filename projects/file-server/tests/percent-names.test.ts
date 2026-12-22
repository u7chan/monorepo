import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, rm } from "node:fs/promises"
import * as path from "node:path"
import { createTestSession } from "./helpers/auth"
import { createTestApp } from "./helpers/createTestApp"

const UPLOAD_DIR = "./tmp-test-percent-names"
const PUBLIC_DIR = path.join(UPLOAD_DIR, "public")
const zipAvailable = Bun.spawnSync(["which", "zip"]).exitCode === 0

let app: Awaited<ReturnType<typeof createTestApp>>

function get(url: string, headers: Record<string, string> = {}) {
  return app.request(new Request(`http://localhost${url}`, { headers }))
}

async function listRowLinks(
  listUrl: string,
  name: string,
): Promise<{ open: string; download: string }> {
  const html = await (await get(listUrl)).text()
  const row = html
    .split("<li")
    .find((candidate) => candidate.includes(`>${name}<`))
  const readUrl = (pattern: RegExp) => {
    const url = row?.match(pattern)?.[1]
    if (!url) {
      throw new Error(`No link matching ${pattern} for ${name}`)
    }
    return url.replaceAll("&amp;", "&")
  }
  return {
    open: readUrl(/hx-get="(\/(?:browse|file)\?[^"]+)"/),
    download: readUrl(/href="(\/file\/(?:download|archive)\?[^"]+)"/),
  }
}

beforeEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
  app = await createTestApp({ uploadDir: UPLOAD_DIR })
})

afterEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
})

describe("names containing % opened from the list", () => {
  it.each(["100%.txt", "a%20b.txt", "%E3%81%82.txt", "x%2Fy.txt"])(
    "opens and downloads %p",
    async (name) => {
      await Bun.write(path.join(PUBLIC_DIR, name), `content of ${name}`)

      const links = await listRowLinks("/browse?path=public", name)
      const viewer = await get(links.open, { "HX-Request": "true" })
      const download = await get(links.download)

      expect(viewer.status).toBe(200)
      expect(await viewer.text()).toContain(`content of ${name}`)
      expect(download.status).toBe(200)
      expect(await download.text()).toBe(`content of ${name}`)
    },
  )

  it("returns each file's own content when the decoded name also exists", async () => {
    await Bun.write(path.join(PUBLIC_DIR, "a b.txt"), "space")
    await Bun.write(path.join(PUBLIC_DIR, "a%20b.txt"), "percent")

    const space = await listRowLinks("/browse?path=public", "a b.txt")
    const percent = await listRowLinks("/browse?path=public", "a%20b.txt")

    expect(await (await get(space.download)).text()).toBe("space")
    expect(await (await get(percent.download)).text()).toBe("percent")
  })

  it("does not fall back to the decoded name when the file is missing", async () => {
    await Bun.write(path.join(PUBLIC_DIR, "a b.txt"), "space")

    const res = await get("/file/download?path=public%2Fa%2520b.txt")

    expect(res.status).toBe(400)
  })

  it("lists a directory and the files inside it", async () => {
    await mkdir(path.join(PUBLIC_DIR, "50%"), { recursive: true })
    await Bun.write(path.join(PUBLIC_DIR, "50%", "100%.txt"), "nested")

    const directory = await listRowLinks("/browse?path=public", "50%/")
    const file = await listRowLinks(directory.open, "100%.txt")
    const fullPage = await get("/?path=public%2F50%25")

    expect(await (await get(file.download)).text()).toBe("nested")
    expect(fullPage.status).toBe(200)
    expect(await fullPage.text()).toContain("100%.txt")
  })

  it("downloads a directory as a zip archive", async () => {
    if (!zipAvailable) return

    await mkdir(path.join(PUBLIC_DIR, "50%"), { recursive: true })
    await Bun.write(path.join(PUBLIC_DIR, "50%", "100%.txt"), "nested")

    const links = await listRowLinks("/browse?path=public", "50%/")
    const res = await get(links.download)

    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Disposition")).toContain("50%25.zip")
    expect(Buffer.from(await res.arrayBuffer()).toString("latin1")).toContain(
      "100%.txt",
    )
  })

  it("serves /file/raw", async () => {
    await Bun.write(path.join(PUBLIC_DIR, "100%.txt"), "raw")

    const res = await get("/file/raw?path=public%2F100%25.txt")

    expect(res.status).toBe(200)
    expect(await res.text()).toBe("raw")
  })
})

describe("names containing % in the API", () => {
  it.each(["50%", "a%20b", "c#d", "x%2Fy"])(
    "lists the directory %p",
    async (name) => {
      await mkdir(path.join(PUBLIC_DIR, name), { recursive: true })
      await Bun.write(path.join(PUBLIC_DIR, name, "in.txt"), "in")

      const res = await get(`/api/public/${encodeURIComponent(name)}`)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        files: [{ name: "in.txt", type: "file", size: 2 }],
      })
    },
  )

  it("lists a directory when the URL leaves % unescaped", async () => {
    await mkdir(path.join(PUBLIC_DIR, "50%"), { recursive: true })
    await Bun.write(path.join(PUBLIC_DIR, "50%", "in.txt"), "in")

    const res = await get("/api/public/50%")

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ files: [{ name: "in.txt" }] })
  })

  it.each([
    "public/%2e%2e%2fprivate",
    "public/%2e%2e%5cprivate",
    "public%2f..%2fprivate",
    "public/a%00b",
    "public/%/..%2f..%2fprivate",
  ])("rejects the listing path %p", async (encodedPath) => {
    const res = await get(`/api/${encodedPath}`)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { name: "PathError" } })
  })

  it.each(["50%", "a%20b", "c#d", "e&f"])(
    "redirects to the listing of %p after deleting a file in it",
    async (name) => {
      await mkdir(path.join(PUBLIC_DIR, name), { recursive: true })
      await Bun.write(path.join(PUBLIC_DIR, name, "gone.txt"), "gone")
      await Bun.write(path.join(PUBLIC_DIR, name, "kept.txt"), "kept")
      const form = new FormData()
      form.append("path", `public/${name}/gone.txt`)

      const res = await app.request(
        new Request("http://localhost/api/delete", {
          method: "POST",
          body: form,
        }),
      )
      const listing = await get(res.headers.get("location") ?? "")

      expect(res.status).toBe(301)
      expect(listing.status).toBe(200)
      expect(await listing.text()).toContain("kept.txt")
    },
  )
})

describe("path traversal through ?path=", () => {
  const SESSION_SECRET = "0123456789abcdef0123456789abcdef"
  let headers: Record<string, string>

  beforeEach(async () => {
    app = await createTestApp({
      uploadDir: UPLOAD_DIR,
      sessionSecret: SESSION_SECRET,
      seedUsers: [
        { username: "admin", password: "admin-pass", role: "admin" },
        { username: "alice", password: "alice-pass", role: "user" },
      ],
    })
    await Bun.write(
      path.join(UPLOAD_DIR, "private", "admin", "secret.txt"),
      "admin secret",
    )
    const session = await createTestSession("alice", SESSION_SECRET)
    headers = { Cookie: session.cookie }
  })

  it.each([
    "private%2Falice%2F..%2Fadmin%2Fsecret.txt",
    "private%2Falice%2F%2e%2e%2fadmin%2fsecret.txt",
    "private%2Falice%2F%2e%2e%5cadmin%5csecret.txt",
    "public%2F%2e%2e%2fprivate%2fadmin%2fsecret.txt",
  ])("denies %p", async (encodedPath) => {
    for (const route of ["/file/download", "/file/raw", "/browse", "/"]) {
      const res = await get(`${route}?path=${encodedPath}`, headers)

      expect(res.status).toBe(403)
      expect(await res.text()).not.toContain("admin secret")
    }
  })

  it.each([
    "private%2Falice%2F%252e%252e%252fadmin%252fsecret.txt",
    "private%2Falice%2F%252e%252e%2fadmin%2fsecret.txt",
    "private%2Falice%2F%252e%252e%255cadmin%255csecret.txt",
  ])("treats double-encoded %p as a literal name", async (encodedPath) => {
    const res = await get(`/file/download?path=${encodedPath}`, headers)

    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain("admin secret")
  })
})
