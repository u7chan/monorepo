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
  const config = loadConfig({
    HOST: "127.0.0.1",
    PORT: "0",
    MAX_ASSET_BYTES: String(6 * 1024 * 1024),
  })
  const assetStore = createAssetStore({
    maxAssetBytes: config.maxAssetBytes,
    maxStoreBytes: config.maxStoreBytes,
    ttlMs: config.assetTtlMs,
  })
  const sceneStore = createSceneStore({
    assetStore,
    allowedAssetRoots: [],
    maxAssetBytes: config.maxAssetBytes,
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

  test("POST /api/assets は 4 MiB 超の JSON .gltf を受理し、上限超ボディは 413 で拒否する", async () => {
    const pad = " ".repeat(4_500_000)
    const gltfBody = `{"asset":{"version":"2.0"}${pad}}`
    const okRes = await fetch(`${baseUrl}/api/assets?filename=large.gltf`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: gltfBody,
    })
    expect(okRes.status).toBe(201)
    const uploaded = (await okRes.json()) as {
      assetId: string
      format: string
    }
    expect(uploaded.format).toBe("gltf")
    await fetch(`${baseUrl}/api/assets/${uploaded.assetId}`, {
      method: "DELETE",
    })

    const tooLarge = new Uint8Array(config.maxAssetBytes + 1024)
    const rejectRes = await fetch(`${baseUrl}/api/assets?filename=huge.glb`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: tooLarge,
    })
    expect(rejectRes.status).toBe(413)
  })

  test("GLB アップロード → scene_load → 4面シート描画 → scene_patch → 差分プレビューの一連フロー", async () => {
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
    expect(webpBytes.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(webpBytes.subarray(8, 12).toString("ascii")).toBe("WEBP")

    const sheetMeta = getTextJson(sheetRes.content as ContentBlock[])
    expect(sheetMeta.cameras.length).toBe(4)
    expect(sheetMeta.images[0].width).toBeLessThanOrEqual(768)
    expect(
      sheetMeta.cameras.every((c: { clipped: boolean }) => !c.clipped),
    ).toBe(true)

    // 同一シーン比較では ghost_overlay の changedPixelRatio が 0 になる
    const sameDiffRes = await client.callTool({
      name: "render_preview",
      arguments: {
        sceneId: loaded.sceneId,
        viewBundle: "single_iso",
        diffWith: { revision: 1, mode: "ghost_overlay" },
        image: { format: "png", width: 256, height: 256 },
      },
    })
    expect(sameDiffRes.isError).toBeFalsy()
    const sameDiffMeta = getTextJson(sameDiffRes.content as ContentBlock[])
    expect(sameDiffMeta.diff.changedPixelRatio).toBe(0)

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

    const badPatch = await client.callTool({
      name: "scene_patch",
      arguments: {
        sceneId: loaded.sceneId,
        ops: [{ op: "remove_node", name: "non_existent_node" }],
      },
    })
    expect(badPatch.isError).toBe(true)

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

    const delRes = await fetch(`${baseUrl}/api/assets/${uploaded.assetId}`, {
      method: "DELETE",
    })
    expect(delRes.status).toBe(200)
  })

  test("同一 sceneId への並行 scene_patch が直列化されて両方の変更が保持される", async () => {
    const loadRes = await client.callTool({
      name: "scene_load",
      arguments: {
        source: {
          kind: "primitives",
          items: [{ name: "base_box", shape: "box" }],
        },
      },
    })
    const { sceneId } = getTextJson(loadRes.content as ContentBlock[])

    const [r1, r2] = await Promise.all([
      client.callTool({
        name: "scene_patch",
        arguments: {
          sceneId,
          ops: [
            {
              op: "upsert_node",
              name: "addon_a",
              source: {
                kind: "primitives",
                items: [{ name: "mesh_a", shape: "sphere", radius: 0.2 }],
              },
              transform: { position: [1, 0, 0] },
            },
          ],
        },
      }),
      client.callTool({
        name: "scene_patch",
        arguments: {
          sceneId,
          ops: [
            {
              op: "upsert_node",
              name: "addon_b",
              source: {
                kind: "primitives",
                items: [{ name: "mesh_b", shape: "cone", radius: 0.2 }],
              },
              transform: { position: [-1, 0, 0] },
            },
          ],
        },
      }),
    ])
    expect(r1.isError).toBeFalsy()
    expect(r2.isError).toBeFalsy()

    const inspectRes = await client.callTool({
      name: "inspect_geometry",
      arguments: { sceneId },
    })
    const inspected = getTextJson(inspectRes.content as ContentBlock[])
    const nodeNames = inspected.summary.nodes.map(
      (n: { name: string }) => n.name,
    )
    expect(nodeNames).toContain("mesh_a")
    expect(nodeNames).toContain("mesh_b")
    expect(inspected.revision).toBe(3)
  })

  test("inspect_geometry のスケール・ワールド変換対応と正投影カメラの縦長/高倍率対応", async () => {
    // 1. 小スケール球・拡大球は退化誤検知しない
    const normalSpheres = await client.callTool({
      name: "scene_load",
      arguments: {
        source: {
          kind: "primitives",
          items: [
            { name: "tiny_sphere", shape: "sphere", radius: 0.01 },
            {
              name: "scaled_sphere",
              shape: "sphere",
              radius: 0.05,
              transform: { position: [0, 0, 0], scale: 100 },
            },
          ],
        },
      },
    })
    const normalId = getTextJson(
      normalSpheres.content as ContentBlock[],
    ).sceneId
    const tinyInspect = await client.callTool({
      name: "inspect_geometry",
      arguments: {
        sceneId: normalId,
        nodeName: "tiny_sphere",
        checks: ["degenerate", "normals"],
      },
    })
    const tinyData = getTextJson(tinyInspect.content as ContentBlock[])
    expect(tinyData.checks.degenerate.degenerateTriangleCount).toBe(0)
    expect(tinyData.checks.normals.inwardFacingEstimateRatio).toBe(0)

    const scaledInspect = await client.callTool({
      name: "inspect_geometry",
      arguments: {
        sceneId: normalId,
        nodeName: "scaled_sphere",
        checks: ["degenerate"],
      },
    })
    expect(
      getTextJson(scaledInspect.content as ContentBlock[]).checks.degenerate
        .degenerateTriangleCount,
    ).toBe(0)

    // 2. scale: [1, 0, 1] で潰したボックスはワールド空間で退化三角形として検知される
    const flatBox = await client.callTool({
      name: "scene_load",
      arguments: {
        source: {
          kind: "primitives",
          items: [
            {
              name: "flat_box",
              shape: "box",
              size: [1, 1, 1],
              transform: { scale: [1, 0, 1] },
            },
          ],
        },
      },
    })
    const flatInspect = await client.callTool({
      name: "inspect_geometry",
      arguments: {
        sceneId: getTextJson(flatBox.content as ContentBlock[]).sceneId,
        checks: ["degenerate"],
      },
    })
    expect(
      getTextJson(flatInspect.content as ContentBlock[]).checks.degenerate
        .degenerateTriangleCount,
    ).toBeGreaterThan(0)

    // 3. 正投影の縦長(side_by_side)見切れ防止 & 高 zoom 時のバウンディング球外配置
    const wideBoxRes = await client.callTool({
      name: "render_preview",
      arguments: {
        source: {
          kind: "primitives",
          items: [{ name: "wide_box", shape: "box", size: [4, 1, 1] }],
        },
        diffWith: {
          source: {
            kind: "primitives",
            items: [{ name: "wide_box", shape: "box", size: [4, 1, 1] }],
          },
          mode: "side_by_side",
        },
        views: [{ kind: "preset", preset: "front" }],
        image: { format: "png", width: 512, height: 512 },
      },
    })
    expect(wideBoxRes.isError).toBeFalsy()
    const wideMeta = getTextJson(wideBoxRes.content as ContentBlock[])
    expect(wideMeta.cameras[0].clipped).toBe(false)

    const zoomRes = await client.callTool({
      name: "render_preview",
      arguments: {
        source: {
          kind: "primitives",
          items: [{ name: "unit_box", shape: "box", size: [1, 1, 1] }],
        },
        views: [{ kind: "preset", preset: "front", zoom: 5 }],
        image: { format: "png", width: 256, height: 256 },
      },
    })
    expect(zoomRes.isError).toBeFalsy()
    const zoomMeta = getTextJson(zoomRes.content as ContentBlock[])
    expect(zoomMeta.cameras[0].projection).toBe("orthographic")
    expect(zoomMeta.cameras[0].position[2]).toBeGreaterThan(1.5)
  })

  test("回転したパーツの寸法は実形状に一致し、床下警告・干渉の誤検知も起きない", async () => {
    const loadRes = await client.callTool({
      name: "scene_load",
      arguments: {
        source: {
          kind: "primitives",
          items: [
            {
              name: "rotated_sphere",
              shape: "sphere",
              radius: 0.5,
              transform: { position: [0, 0.5, 0], rotationDeg: [45, 0, 45] },
            },
            {
              name: "neighbor_box",
              shape: "box",
              size: [1, 1, 1],
              transform: { position: [1.1, 0.5, 0] },
            },
          ],
        },
      },
    })
    expect(loadRes.isError).toBeFalsy()
    const loaded = getTextJson(loadRes.content as ContentBlock[])
    const sphere = loaded.nodes.find(
      (n: { name: string }) => n.name === "rotated_sphere",
    )
    for (const extent of sphere.size) expect(extent).toBeCloseTo(1, 1)
    expect(loaded.bounds.size[0]).toBeCloseTo(2.1, 1)
    expect(loaded.warnings).toEqual([])

    const inspectRes = await client.callTool({
      name: "inspect_geometry",
      arguments: {
        sceneId: loaded.sceneId,
        checks: ["bounds", "scale", "intersections"],
      },
    })
    expect(inspectRes.isError).toBeFalsy()
    const { checks } = getTextJson(inspectRes.content as ContentBlock[])
    expect(checks.bounds.size[0]).toBeCloseTo(2.1, 1)
    expect(checks.scale.belowGroundY).toBe(false)
    expect(checks.intersections).toEqual([])
  })

  test("インライン頂点メッシュの backface 描画と inspect_geometry のパーツ干渉検知", async () => {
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

    const oneshotRes = await client.callTool({
      name: "render_preview",
      arguments: {
        source: {
          kind: "mesh",
          mesh: {
            name: "single_tri",
            positions: [0, 0, 0, 1, 0, 0, 0.5, 1, 0],
            indices: [0, 2, 1],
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
