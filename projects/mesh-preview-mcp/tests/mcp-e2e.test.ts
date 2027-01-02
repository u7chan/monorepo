import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { createApp } from "../src/app"
import { loadConfig } from "../src/config"
import { createRendererPool } from "../src/renderer/pool"
import { createAssetStore } from "../src/store/assetStore"
import { createSceneStore } from "../src/store/sceneStore"
import { createSamplePyramidGlb } from "./helpers"

type TextContentBlock = { type: "text"; text: string }
type ImageContentBlock = { type: "image"; data: string; mimeType: string }
type ContentBlock = TextContentBlock | ImageContentBlock

function getTextJson(content: ContentBlock[]) {
  const textBlock = content.find(
    (block): block is TextContentBlock => block.type === "text",
  )
  if (!textBlock) throw new Error("text コンテンツがありません")
  return JSON.parse(textBlock.text)
}

function getImages(content: ContentBlock[]): ImageContentBlock[] {
  return content.filter(
    (block): block is ImageContentBlock => block.type === "image",
  )
}

describe("mesh-preview-mcp Streamable HTTP E2E", () => {
  const config = loadConfig({ HOST: "127.0.0.1", PORT: "0" })
  const assetStore = createAssetStore({
    maxAssetBytes: config.maxAssetBytes,
    maxStoreBytes: config.maxStoreBytes,
    ttlMs: config.assetTtlMs,
  })
  const sceneStore = createSceneStore({
    assetStore,
    allowedAssetRoots: [],
    maxBase64Bytes: config.maxBase64Bytes,
    maxInlineVertices: config.maxInlineVertices,
    maxRevisions: config.maxRevisions,
    ttlMs: config.sceneTtlMs,
  })
  const renderer = createRendererPool({
    concurrency: 1,
    timeoutMs: 20_000,
  })

  let server: ReturnType<typeof Bun.serve>
  let baseUrl: string
  let client: Client

  beforeAll(async () => {
    const app = createApp({ config, assetStore, sceneStore, renderer })
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 60,
      fetch: app.fetch,
    })
    baseUrl = server.url.toString().replace(/\/$/, "")

    const transport = new StreamableHTTPClientTransport(
      new URL(`${baseUrl}/mcp`),
    )
    client = new Client({ name: "mesh-preview-test-client", version: "0.1.0" })
    await client.connect(transport)
  })

  afterAll(async () => {
    await client?.close()
    await renderer.close()
    await server?.stop(true)
  })

  test("healthz と MCP listTools が動作する", async () => {
    const res = await fetch(`${baseUrl}/healthz`)
    expect(res.status).toBe(200)
    const health = (await res.json()) as { ok: boolean }
    expect(health.ok).toBe(true)

    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([
      "inspect_geometry",
      "render_preview",
      "scene_load",
      "scene_patch",
    ])
  })

  test("GLB アップロード → scene_load → 4面シート描画 → scene_patch → 差分プレビューの一連フロー", async () => {
    // 1. POST /api/assets で GLB を登録
    const glb = createSamplePyramidGlb()
    const form = new FormData()
    form.append(
      "file",
      new File([glb], "pyramid.glb", { type: "model/gltf-binary" }),
    )

    const uploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form,
    })
    expect(uploadRes.status).toBe(201)
    const uploaded = (await uploadRes.json()) as {
      assetId: string
      format: string
      bytes: number
    }
    expect(uploaded.format).toBe("glb")
    expect(uploaded.bytes).toBe(glb.byteLength)

    // 2. scene_load
    const loadRes = await client.callTool({
      name: "scene_load",
      arguments: {
        source: { kind: "asset", assetId: uploaded.assetId },
        unitLabel: "m",
      },
    })
    expect(loadRes.isError).toBeFalsy()
    const loaded = getTextJson(loadRes.content as ContentBlock[])
    expect(loaded.revision).toBe(1)
    expect(loaded.stats.triangleCount).toBe(6)
    expect(loaded.bounds.size[1]).toBeCloseTo(1.2, 2)
    expect(loaded.nodes.map((n: { name: string }) => n.name)).toContain(
      "pyramid_body",
    )

    // 3. render_preview (sheet_4)
    const sheetRes = await client.callTool({
      name: "render_preview",
      arguments: {
        sceneId: loaded.sceneId,
        viewBundle: "sheet_4",
        image: { format: "webp", width: 384, height: 384, maxDimension: 768 },
      },
    })
    expect(sheetRes.isError).toBeFalsy()
    const sheetImages = getImages(sheetRes.content as ContentBlock[])
    expect(sheetImages.length).toBe(1)
    expect(sheetImages[0]?.mimeType).toBe("image/webp")
    const webpBytes = Buffer.from(sheetImages[0]!.data, "base64")
    // RIFF....WEBP マジックバイト検証
    expect(webpBytes.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(webpBytes.subarray(8, 12).toString("ascii")).toBe("WEBP")

    const sheetMeta = getTextJson(sheetRes.content as ContentBlock[])
    expect(sheetMeta.cameras.length).toBe(4)
    expect(sheetMeta.images[0].width).toBeLessThanOrEqual(768)
    expect(
      sheetMeta.cameras.every((c: { clipped: boolean }) => !c.clipped),
    ).toBe(true)

    // 4. scene_patch で頂点(index 4: apex)を引き上げ、パーツ追加
    const patchRes = await client.callTool({
      name: "scene_patch",
      arguments: {
        sceneId: loaded.sceneId,
        ops: [
          {
            op: "patch_vertices",
            name: "pyramid_body",
            updates: [{ index: 4, delta: [0, 0.8, 0] }],
          },
          {
            op: "upsert_node",
            name: "cap_sphere",
            source: {
              kind: "primitives",
              items: [
                {
                  name: "cap_mesh",
                  shape: "sphere",
                  radius: 0.2,
                  material: { color: "#f97316" },
                },
              ],
            },
            transform: { position: [0, 2.0, 0] },
          },
        ],
      },
    })
    expect(patchRes.isError).toBeFalsy()
    const patched = getTextJson(patchRes.content as ContentBlock[])
    expect(patched.revision).toBe(2)
    expect(patched.previousRevision).toBe(1)
    expect(patched.bboxSizeDelta[1]).toBeGreaterThan(0.9)

    // 5. 存在しないノードへのパッチはエラーになりリビジョンが進まない
    const badPatch = await client.callTool({
      name: "scene_patch",
      arguments: {
        sceneId: loaded.sceneId,
        ops: [{ op: "remove_node", name: "non_existent_node" }],
      },
    })
    expect(badPatch.isError).toBe(true)

    // 6. 差分プレビュー (ghost_overlay & side_by_side)
    const ghostRes = await client.callTool({
      name: "render_preview",
      arguments: {
        sceneId: loaded.sceneId,
        viewBundle: "single_iso",
        diffWith: { revision: 1, mode: "ghost_overlay" },
        image: { format: "png", width: 384, height: 384 },
      },
    })
    expect(ghostRes.isError).toBeFalsy()
    const ghostMeta = getTextJson(ghostRes.content as ContentBlock[])
    expect(ghostMeta.diff.mode).toBe("ghost_overlay")
    expect(ghostMeta.diff.changedPixelRatio).toBeGreaterThan(0.01)

    const sbsRes = await client.callTool({
      name: "render_preview",
      arguments: {
        sceneId: loaded.sceneId,
        views: [{ kind: "orbit", azimuthDeg: 30, elevationDeg: 18 }],
        diffWith: { mode: "side_by_side" },
        image: { format: "webp", width: 320, height: 320 },
      },
    })
    expect(sbsRes.isError).toBeFalsy()
    const sbsMeta = getTextJson(sbsRes.content as ContentBlock[])
    expect(sbsMeta.diff.mode).toBe("side_by_side")
    expect(sbsMeta.diff.changedPixelRatio).toBeGreaterThan(0.01)

    // 7. DELETE /api/assets/:id
    const delRes = await fetch(`${baseUrl}/api/assets/${uploaded.assetId}`, {
      method: "DELETE",
    })
    expect(delRes.status).toBe(200)
  })

  test("インライン頂点メッシュの backface 描画と inspect_geometry の異常検知", async () => {
    // 退化三角形とパーツ干渉を含むシーンを作成
    const loadRes = await client.callTool({
      name: "scene_load",
      arguments: {
        source: {
          kind: "primitives",
          items: [
            {
              name: "part_a",
              shape: "box",
              size: [1, 1, 1],
              transform: { position: [0, 0.5, 0] },
            },
            {
              name: "part_b",
              shape: "box",
              size: [1, 1, 1],
              transform: { position: [0.4, 0.5, 0] },
            },
          ],
        },
      },
    })
    expect(loadRes.isError).toBeFalsy()
    const { sceneId } = getTextJson(loadRes.content as ContentBlock[])

    const inspectRes = await client.callTool({
      name: "inspect_geometry",
      arguments: { sceneId },
    })
    expect(inspectRes.isError).toBeFalsy()
    const inspected = getTextJson(inspectRes.content as ContentBlock[])
    expect(inspected.checks.intersections.length).toBe(1)
    expect(inspected.checks.intersections[0].overlapSize[0]).toBeCloseTo(0.6, 2)

    // ワンショットのインライン頂点 + backface モード描画
    const oneshotRes = await client.callTool({
      name: "render_preview",
      arguments: {
        source: {
          kind: "mesh",
          mesh: {
            name: "single_tri",
            positions: [0, 0, 0, 1, 0, 0, 0.5, 1, 0],
            indices: [0, 2, 1], // 裏向き三角形
          },
        },
        views: [{ kind: "preset", preset: "front" }],
        renderMode: "backface",
        image: { format: "png", width: 256, height: 256 },
      },
    })
    expect(oneshotRes.isError).toBeFalsy()
    const imgs = getImages(oneshotRes.content as ContentBlock[])
    expect(imgs.length).toBe(1)
    expect(imgs[0]?.mimeType).toBe("image/png")
  })
})
