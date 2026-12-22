import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, readdir, rm } from "node:fs/promises"
import * as path from "node:path"
import { createTestApp } from "./helpers/createTestApp"

const UPLOAD_DIR = "./tmp-test-file-as-directory"
const PUBLIC_DIR = path.join(UPLOAD_DIR, "public")
let app: Awaited<ReturnType<typeof createTestApp>>

async function readError(res: Response) {
  const body = (await res.json()) as { error: { name: string } }
  return { status: res.status, name: body.error.name }
}

function post(url: string, fields: Record<string, string>) {
  return app.request(
    new Request(`http://localhost${url}`, {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
  )
}

beforeEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
  app = await createTestApp({ uploadDir: UPLOAD_DIR })
  await mkdir(path.join(PUBLIC_DIR, "dir"))
  await Bun.write(path.join(PUBLIC_DIR, "plain.txt"), "plain")
  await Bun.write(path.join(PUBLIC_DIR, "src.txt"), "src")
})

afterEach(async () => {
  await rm(UPLOAD_DIR, { recursive: true, force: true })
})

describe("a file used as a directory", () => {
  it.each([
    ["/public/plain.txt/x", 404, "NotFound"],
    ["/api/public/plain.txt", 400, "DirNotFound"],
    ["/api/public/plain.txt/x", 400, "DirNotFound"],
    ["/?path=public/plain.txt/x", 400, "NotFound"],
    ["/browse?path=public/plain.txt/x", 400, "NotFound"],
    ["/file?path=public/plain.txt/x", 400, "NotFound"],
    ["/file/raw?path=public/plain.txt/x", 400, "NotFound"],
    ["/file/download?path=public/plain.txt/x", 400, "NotFound"],
    ["/file/archive?path=public/plain.txt/x", 400, "NotFound"],
    ["/file/preview/public/plain.txt/x", 400, "NotFound"],
    [
      "/api/move/picker?source=public/src.txt&dest=public/plain.txt",
      400,
      "DestNotFound",
    ],
  ])("GET %s returns %d %s", async (url, status, name) => {
    const res = await app.request(new Request(`http://localhost${url}`))

    expect(await readError(res)).toEqual({ status, name })
  })

  it.each([
    ["/api/delete", { path: "public/plain.txt/x" }, "FileNotFound"],
    ["/api/rename", { path: "public/plain.txt/x", name: "y" }, "FileNotFound"],
    [
      "/api/update",
      { path: "public/plain.txt/x", content: "z" },
      "FileNotFound",
    ],
    [
      "/api/move",
      { path: "public/plain.txt/x", destination: "public/dir" },
      "FileNotFound",
    ],
    [
      "/api/move",
      { path: "public/src.txt", destination: "public/plain.txt/x" },
      "DestNotFound",
    ],
    ["/api/mkdir", { path: "public/plain.txt", folder: "f" }, "DirNotFound"],
    ["/api/file", { path: "public/plain.txt", file: "f" }, "DirNotFound"],
  ])("POST %s with %o returns 400 %s", async (url, fields, name) => {
    const res = await post(url, fields as Record<string, string>)

    expect(await readError(res)).toEqual({ status: 400, name })
    expect((await readdir(PUBLIC_DIR)).sort()).toEqual([
      "dir",
      "plain.txt",
      "src.txt",
    ])
    expect(await Bun.file(path.join(PUBLIC_DIR, "plain.txt")).text()).toBe(
      "plain",
    )
  })
})

describe("creating an entry in a missing directory", () => {
  it.each([
    ["/api/mkdir", { path: "public/none", folder: "f" }],
    ["/api/file", { path: "public/none", file: "f" }],
  ])("POST %s returns 400 DirNotFound", async (url, fields) => {
    const res = await post(url, fields as Record<string, string>)

    expect(await readError(res)).toEqual({ status: 400, name: "DirNotFound" })
  })
})
