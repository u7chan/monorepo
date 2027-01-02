import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AssetStoreError,
  createAssetStore,
  detectModelFormat,
} from "../src/store/assetStore"
import { createSceneStore, SceneStoreError } from "../src/store/sceneStore"
import { createSamplePyramidGlb } from "./helpers"

describe("AssetStore", () => {
  test("GLB マジックバイトと拡張子から形式を判定できる", () => {
    const glb = createSamplePyramidGlb()
    expect(detectModelFormat(glb)).toBe("glb")
    expect(
      detectModelFormat(new TextEncoder().encode("v 0 0 0\n"), "a.obj"),
    ).toBe("obj")
    expect(detectModelFormat(new TextEncoder().encode("solid foo\n"))).toBe(
      "stl",
    )
  })

  test("サイズ上限超過・LRU 退避・TTL 期限切れが機能する", () => {
    let clock = 1_000
    const store = createAssetStore({
      maxAssetBytes: 100,
      maxStoreBytes: 150,
      ttlMs: 500,
      now: () => clock,
    })

    const small = new TextEncoder().encode(
      "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    )
    const a1 = store.put(small, { filename: "a.obj" })
    expect(store.get(a1.assetId)?.format).toBe("obj")

    expect(() =>
      store.put(new Uint8Array(120), { filename: "big.glb" }),
    ).toThrow(AssetStoreError)

    const p1 = new TextEncoder().encode(`# ${"a".repeat(75)}\nv 0 0 0`)
    const p2 = new TextEncoder().encode(`# ${"b".repeat(75)}\nv 0 0 0`)
    const b1 = store.put(p1, { filename: "p1.obj" })
    const b2 = store.put(p2, { filename: "p2.obj" })
    expect(store.get(b1.assetId)).toBeUndefined()
    expect(store.get(b2.assetId)).toBeDefined()

    clock += 600
    expect(store.get(b2.assetId)).toBeUndefined()
    expect(store.stats().count).toBe(0)
  })
})

describe("SceneStore", () => {
  function makeStores(overrides?: {
    allowedAssetRoots?: string[]
    maxAssetBytes?: number
    ttlMs?: number
    now?: () => number
  }) {
    const assetStore = createAssetStore({
      maxAssetBytes: overrides?.maxAssetBytes ?? 1024 * 1024,
      maxStoreBytes: 4 * 1024 * 1024,
      ttlMs: 60_000,
    })
    const sceneStore = createSceneStore({
      assetStore,
      allowedAssetRoots: overrides?.allowedAssetRoots ?? [],
      maxAssetBytes: overrides?.maxAssetBytes ?? 1024 * 1024,
      maxBase64Bytes: 1024,
      maxInlineVertices: 10,
      maxRevisions: 3,
      ttlMs: overrides?.ttlMs ?? 60_000,
      now: overrides?.now,
    })
    return { assetStore, sceneStore }
  }

  test("リビジョンリングバッファと未コミット時のロールバックが機能する", () => {
    const { sceneStore } = makeStores()
    const loaded = sceneStore.load({
      source: {
        kind: "primitives",
        items: [{ name: "box1", shape: "box" }],
      },
    })
    expect(loaded.revision).toBe(1)

    const prepared = sceneStore.preparePatch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [1, 0, 0] },
    ])
    expect(prepared.nextRevision).toBe(2)
    expect(sceneStore.resolveRevision(loaded.sceneId).revision).toBe(1)

    sceneStore.patch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [1, 0, 0] },
    ])
    sceneStore.patch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [2, 0, 0] },
    ])
    const rev4 = sceneStore.patch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [3, 0, 0] },
    ])
    expect(rev4.revision).toBe(4)
    expect(
      sceneStore.resolveRevision(loaded.sceneId).availableRevisions,
    ).toEqual([2, 3, 4])
    expect(() => sceneStore.resolveRevision(loaded.sceneId, 1)).toThrow(
      SceneStoreError,
    )
  })

  test("並行更新や期限切れ後の古い preparePatch.commit() を拒否する", () => {
    let clock = 1_000
    const { sceneStore } = makeStores({ ttlMs: 500, now: () => clock })
    const loaded = sceneStore.load({
      source: {
        kind: "primitives",
        items: [{ name: "box1", shape: "box" }],
      },
    })

    const p1 = sceneStore.preparePatch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [1, 0, 0] },
    ])
    const p2 = sceneStore.preparePatch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [2, 0, 0] },
    ])
    p1.commit()
    expect(() => p2.commit()).toThrow(SceneStoreError)

    const p3 = sceneStore.preparePatch(loaded.sceneId, [
      { op: "set_transform", name: "box1", position: [3, 0, 0] },
    ])
    clock += 600
    expect(() => p3.commit()).toThrow(SceneStoreError)
  })

  test("local_file の既定無効・ディレクトリ拒否・サイズ上限チェック・頂点範囲外検証が機能する", () => {
    const { sceneStore } = makeStores()

    expect(() =>
      sceneStore.resolveOneShot({ kind: "local_file", path: "/etc/passwd" }),
    ).toThrow(SceneStoreError)

    expect(() =>
      sceneStore.resolveOneShot({
        kind: "mesh",
        mesh: {
          positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
          indices: [0, 1, 5],
        },
      }),
    ).toThrow(SceneStoreError)

    const dir = mkdtempSync(join(tmpdir(), "mesh-preview-test-"))
    try {
      const largeFile = join(dir, "huge.obj")
      writeFileSync(largeFile, "v 0 0 0\n".repeat(40))
      const { sceneStore: localStore } = makeStores({
        allowedAssetRoots: [dir],
        maxAssetBytes: 100,
      })

      expect(() =>
        localStore.resolveOneShot({ kind: "local_file", path: dir }),
      ).toThrow(SceneStoreError)
      expect(() =>
        localStore.resolveOneShot({ kind: "local_file", path: largeFile }),
      ).toThrow(SceneStoreError)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
