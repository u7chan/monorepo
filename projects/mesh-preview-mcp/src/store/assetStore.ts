import { randomUUID } from "node:crypto"
import type { ModelFormat } from "../shared/types"

export type StoredAsset = {
  assetId: string
  format: ModelFormat
  filename?: string
  bytes: Uint8Array
  size: number
  createdAt: number
  expiresAt: number
}

export class AssetStoreError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message)
    this.name = "AssetStoreError"
  }
}

export function detectModelFormat(
  bytes: Uint8Array,
  filename?: string,
  explicitFormat?: ModelFormat,
): ModelFormat {
  if (explicitFormat) return explicitFormat

  const lower = filename?.toLowerCase() ?? ""
  if (lower.endsWith(".glb")) return "glb"
  if (lower.endsWith(".gltf")) return "gltf"
  if (lower.endsWith(".obj")) return "obj"
  if (lower.endsWith(".stl")) return "stl"

  // glTF binary magic: "glTF" (0x67 0x6C 0x54 0x46)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  ) {
    return "glb"
  }

  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart()
  if (head.startsWith("{") && head.includes('"asset"')) return "gltf"
  if (head.startsWith("solid ")) return "stl"
  if (/^(v\s|vn\s|vt\s|f\s|o\s|g\s|#)/m.test(head)) return "obj"

  throw new AssetStoreError(
    "ファイル形式を判定できませんでした。拡張子 (.glb/.gltf/.obj/.stl) または format パラメータを指定してください。",
    400,
  )
}

export type AssetStoreOptions = {
  maxAssetBytes: number
  maxStoreBytes: number
  ttlMs: number
  now?: () => number
}

export function createAssetStore(options: AssetStoreOptions) {
  const now = options.now ?? (() => Date.now())
  const assets = new Map<string, StoredAsset>()
  let totalBytes = 0

  function pruneExpired() {
    const current = now()
    for (const [id, entry] of assets) {
      if (entry.expiresAt <= current) {
        assets.delete(id)
        totalBytes -= entry.size
      }
    }
  }

  function evictIfNeeded(incomingBytes: number) {
    while (
      totalBytes + incomingBytes > options.maxStoreBytes &&
      assets.size > 0
    ) {
      const oldestKey = assets.keys().next().value
      if (!oldestKey) break
      const oldest = assets.get(oldestKey)
      assets.delete(oldestKey)
      if (oldest) totalBytes -= oldest.size
    }
  }

  return {
    put(
      bytes: Uint8Array,
      meta?: { filename?: string; format?: ModelFormat },
    ): StoredAsset {
      pruneExpired()

      if (bytes.byteLength === 0) {
        throw new AssetStoreError("空のファイルは登録できません。", 400)
      }
      if (bytes.byteLength > options.maxAssetBytes) {
        throw new AssetStoreError(
          `ファイルサイズ (${bytes.byteLength} bytes) が上限 (${options.maxAssetBytes} bytes) を超えています。`,
          413,
        )
      }

      const format = detectModelFormat(bytes, meta?.filename, meta?.format)
      evictIfNeeded(bytes.byteLength)

      const createdAt = now()
      const assetId = `ast_${randomUUID().replaceAll("-", "").slice(0, 16)}`
      const entry: StoredAsset = {
        assetId,
        format,
        filename: meta?.filename,
        bytes: new Uint8Array(bytes),
        size: bytes.byteLength,
        createdAt,
        expiresAt: createdAt + options.ttlMs,
      }
      assets.set(assetId, entry)
      totalBytes += entry.size
      return entry
    },

    get(assetId: string): StoredAsset | undefined {
      pruneExpired()
      const entry = assets.get(assetId)
      if (!entry) return undefined
      // LRU のため参照時に末尾へ移動して期限を延長する
      assets.delete(assetId)
      entry.expiresAt = now() + options.ttlMs
      assets.set(assetId, entry)
      return entry
    },

    delete(assetId: string): boolean {
      const entry = assets.get(assetId)
      if (!entry) return false
      assets.delete(assetId)
      totalBytes -= entry.size
      return true
    },

    stats() {
      pruneExpired()
      return { count: assets.size, totalBytes }
    },
  }
}

export type AssetStore = ReturnType<typeof createAssetStore>
