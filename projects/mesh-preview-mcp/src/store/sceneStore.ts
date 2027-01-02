import { randomUUID } from "node:crypto"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { resolve, sep } from "node:path"
import type {
  PatchOp,
  ResolvedPatchOp,
  ResolvedScenePayload,
  ResolvedSource,
  SceneSource,
  UpAxis,
} from "../shared/types"
import { type AssetStore, detectModelFormat } from "./assetStore"

export class SceneStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SceneStoreError"
  }
}

export type SceneRevision = {
  revision: number
  baseSource: SceneSource
  ops: PatchOp[]
  createdAt: number
}

export type SceneRecord = {
  sceneId: string
  upAxis: UpAxis
  unitLabel?: string
  revisions: SceneRevision[]
  latestRevision: number
  expiresAt: number
}

export type SceneStoreOptions = {
  assetStore: AssetStore
  allowedAssetRoots: string[]
  maxAssetBytes?: number
  maxBase64Bytes: number
  maxInlineVertices: number
  maxRevisions: number
  ttlMs: number
  maxScenes?: number
  now?: () => number
}

function assertAllowedLocalPath(
  filePath: string,
  allowedRoots: string[],
): string {
  if (allowedRoots.length === 0) {
    throw new SceneStoreError(
      "local_file ソースは無効です。HTTP 環境では POST /api/assets でアップロードした assetId を使用してください。",
    )
  }

  let realTarget: string
  try {
    realTarget = realpathSync(resolve(filePath))
  } catch {
    throw new SceneStoreError(`ローカルファイルが見つかりません: ${filePath}`)
  }

  const allowed = allowedRoots.some((root) => {
    try {
      const realRoot = realpathSync(root)
      return realTarget === realRoot || realTarget.startsWith(realRoot + sep)
    } catch {
      return false
    }
  })

  if (!allowed) {
    throw new SceneStoreError(
      `指定されたパスは許可ディレクトリ (ALLOWED_ASSET_ROOTS) 外のため読み込めません: ${filePath}`,
    )
  }

  return realTarget
}

export function createSceneStore(options: SceneStoreOptions) {
  const now = options.now ?? (() => Date.now())
  const maxScenes = options.maxScenes ?? 100
  const maxAssetBytes = options.maxAssetBytes ?? 20 * 1024 * 1024
  const scenes = new Map<string, SceneRecord>()
  const locks = new Map<string, Promise<unknown>>()

  function pruneExpired() {
    const current = now()
    for (const [id, record] of scenes) {
      if (record.expiresAt <= current) {
        scenes.delete(id)
      }
    }
  }

  function evictOldestIfNeeded() {
    while (scenes.size >= maxScenes) {
      const oldest = scenes.keys().next().value
      if (!oldest) break
      scenes.delete(oldest)
    }
  }

  function resolveSource(source: SceneSource): ResolvedSource {
    switch (source.kind) {
      case "asset": {
        const asset = options.assetStore.get(source.assetId)
        if (!asset) {
          throw new SceneStoreError(
            `Asset "${source.assetId}" が見つからないか期限切れです。POST /api/assets で再アップロードしてください。`,
          )
        }
        return {
          kind: "binary",
          format: source.format ?? asset.format,
          dataBase64: Buffer.from(asset.bytes).toString("base64"),
        }
      }
      case "base64": {
        const decoded = Buffer.from(source.data, "base64")
        if (decoded.byteLength === 0) {
          throw new SceneStoreError("base64 データが空または不正です。")
        }
        if (decoded.byteLength > options.maxBase64Bytes) {
          throw new SceneStoreError(
            `base64 サイズ (${decoded.byteLength} bytes) が上限 (${options.maxBase64Bytes} bytes) を超えています。大きいファイルは POST /api/assets 経由の asset ソースを使用してください。`,
          )
        }
        return {
          kind: "binary",
          format: source.format,
          dataBase64: decoded.toString("base64"),
        }
      }
      case "mesh": {
        const vertexCount = source.mesh.positions.length / 3
        if (vertexCount > options.maxInlineVertices) {
          throw new SceneStoreError(
            `インライン頂点数 (${vertexCount}) が上限 (${options.maxInlineVertices}) を超えています。GLB 等に変換して POST /api/assets で送信してください。`,
          )
        }
        if (source.mesh.indices) {
          for (const idx of source.mesh.indices) {
            if (idx >= vertexCount) {
              throw new SceneStoreError(
                `indices に頂点数 (${vertexCount}) 以上のインデックス (${idx}) が含まれています。`,
              )
            }
          }
        }
        return { kind: "mesh", mesh: source.mesh }
      }
      case "primitives": {
        return { kind: "primitives", items: source.items }
      }
      case "local_file": {
        const realPath = assertAllowedLocalPath(
          source.path,
          options.allowedAssetRoots,
        )
        const stat = statSync(realPath)
        if (!stat.isFile()) {
          throw new SceneStoreError(
            `local_file には通常ファイルを指定してください: ${source.path}`,
          )
        }
        if (stat.size > maxAssetBytes) {
          throw new SceneStoreError(
            `ファイルサイズ (${stat.size} bytes) が上限 (${maxAssetBytes} bytes) を超えています: ${source.path}`,
          )
        }
        const bytes = new Uint8Array(readFileSync(realPath))
        const format = detectModelFormat(bytes, realPath, source.format)
        return {
          kind: "binary",
          format,
          dataBase64: Buffer.from(bytes).toString("base64"),
        }
      }
    }
  }

  function resolveOps(ops: PatchOp[]): ResolvedPatchOp[] {
    const resolved: ResolvedPatchOp[] = []
    for (const op of ops) {
      if (op.op === "replace_scene") continue
      if (op.op === "upsert_node") {
        resolved.push({
          op: "upsert_node",
          name: op.name,
          source: resolveSource(op.source),
          transform: op.transform,
        })
      } else {
        resolved.push(op)
      }
    }
    return resolved
  }

  function getRecord(sceneId: string): SceneRecord {
    pruneExpired()
    const record = scenes.get(sceneId)
    if (!record) {
      const available = [...scenes.keys()]
      const hint =
        available.length > 0
          ? `利用可能な sceneId: ${available.join(", ")}`
          : "現在アクティブなシーンはありません。先に scene_load を呼んでください。"
      throw new SceneStoreError(`Scene "${sceneId}" が見つかりません。${hint}`)
    }
    scenes.delete(sceneId)
    record.expiresAt = now() + options.ttlMs
    scenes.set(sceneId, record)
    return record
  }

  function pushRevision(
    record: SceneRecord,
    baseSource: SceneSource,
    ops: PatchOp[],
  ) {
    const nextRevision = record.latestRevision + 1
    record.latestRevision = nextRevision
    record.revisions.push({
      revision: nextRevision,
      baseSource,
      ops,
      createdAt: now(),
    })
    if (record.revisions.length > options.maxRevisions) {
      record.revisions.splice(0, record.revisions.length - options.maxRevisions)
    }
    record.expiresAt = now() + options.ttlMs
    return record.revisions.at(-1)!
  }

  return {
    async runExclusive<T>(sceneId: string, task: () => Promise<T>): Promise<T> {
      const prev = locks.get(sceneId) ?? Promise.resolve()
      const current = prev.catch(() => {}).then(task)
      locks.set(sceneId, current)
      try {
        return await current
      } finally {
        if (locks.get(sceneId) === current) {
          locks.delete(sceneId)
        }
      }
    },

    prepareLoad(params: {
      sceneId?: string
      source: SceneSource
      upAxis?: UpAxis
      unitLabel?: string
    }): {
      sceneId: string
      nextRevision: number
      payload: ResolvedScenePayload
      commit: () => { sceneId: string; revision: number }
    } {
      pruneExpired()
      const resolvedBase = resolveSource(params.source)
      const upAxis = params.upAxis ?? "auto"
      const existing = params.sceneId ? scenes.get(params.sceneId) : undefined
      const expectedRevision = existing?.latestRevision
      const sceneId =
        existing?.sceneId ??
        params.sceneId ??
        `scn_${randomUUID().replaceAll("-", "").slice(0, 12)}`
      const nextRevision = (existing?.latestRevision ?? 0) + 1
      const unitLabel = params.unitLabel ?? existing?.unitLabel

      return {
        sceneId,
        nextRevision,
        payload: {
          baseSource: resolvedBase,
          ops: [],
          upAxis,
          unitLabel,
        },
        commit: () => {
          pruneExpired()
          const current = scenes.get(sceneId)
          if (existing) {
            if (
              current !== existing ||
              current.latestRevision !== expectedRevision
            ) {
              throw new SceneStoreError(
                `Scene "${sceneId}" は読み込み待機中に更新または退避されました。再試行してください。`,
              )
            }
            current.upAxis = upAxis
            if (params.unitLabel !== undefined)
              current.unitLabel = params.unitLabel
            const rev = pushRevision(current, params.source, [])
            return { sceneId: current.sceneId, revision: rev.revision }
          }
          if (current) {
            throw new SceneStoreError(
              `Scene "${sceneId}" は読み込み待機中に別リクエストで作成されました。再試行してください。`,
            )
          }
          evictOldestIfNeeded()
          const record: SceneRecord = {
            sceneId,
            upAxis,
            unitLabel: params.unitLabel,
            revisions: [],
            latestRevision: 0,
            expiresAt: now() + options.ttlMs,
          }
          const rev = pushRevision(record, params.source, [])
          scenes.set(sceneId, record)
          return { sceneId: record.sceneId, revision: rev.revision }
        },
      }
    },

    load(params: {
      sceneId?: string
      source: SceneSource
      upAxis?: UpAxis
      unitLabel?: string
    }): { sceneId: string; revision: number; payload: ResolvedScenePayload } {
      const prepared = this.prepareLoad(params)
      const committed = prepared.commit()
      return {
        sceneId: committed.sceneId,
        revision: committed.revision,
        payload: prepared.payload,
      }
    },

    preparePatch(
      sceneId: string,
      ops: PatchOp[],
    ): {
      sceneId: string
      nextRevision: number
      previousRevision: number
      payload: ResolvedScenePayload
      previousPayload: ResolvedScenePayload
      commit: () => {
        sceneId: string
        revision: number
        previousRevision: number
      }
    } {
      const record = getRecord(sceneId)
      const prev = record.revisions.at(-1)
      if (!prev) {
        throw new SceneStoreError(
          `Scene "${sceneId}" にリビジョンがありません。`,
        )
      }

      let baseSource = prev.baseSource
      let combinedOps: PatchOp[] = [...prev.ops]

      for (const op of ops) {
        if (op.op === "replace_scene") {
          baseSource = op.source
          combinedOps = []
        } else {
          combinedOps.push(op)
        }
      }

      const payload: ResolvedScenePayload = {
        baseSource: resolveSource(baseSource),
        ops: resolveOps(combinedOps),
        upAxis: record.upAxis,
        unitLabel: record.unitLabel,
      }
      const previousPayload: ResolvedScenePayload = {
        baseSource: resolveSource(prev.baseSource),
        ops: resolveOps(prev.ops),
        upAxis: record.upAxis,
        unitLabel: record.unitLabel,
      }

      return {
        sceneId: record.sceneId,
        nextRevision: record.latestRevision + 1,
        previousRevision: prev.revision,
        payload,
        previousPayload,
        commit: () => {
          pruneExpired()
          const current = scenes.get(sceneId)
          if (current !== record) {
            throw new SceneStoreError(
              `Scene "${sceneId}" は更新中に期限切れまたは退避されました。scene_load からやり直してください。`,
            )
          }
          if (current.latestRevision !== prev.revision) {
            throw new SceneStoreError(
              `Scene "${sceneId}" が並行更新されました (expected rev ${prev.revision}, actual rev ${current.latestRevision})。再試行してください。`,
            )
          }
          const rev = pushRevision(current, baseSource, combinedOps)
          return {
            sceneId: current.sceneId,
            revision: rev.revision,
            previousRevision: prev.revision,
          }
        },
      }
    },

    patch(
      sceneId: string,
      ops: PatchOp[],
    ): {
      sceneId: string
      revision: number
      previousRevision: number
      payload: ResolvedScenePayload
      previousPayload: ResolvedScenePayload
    } {
      const prepared = this.preparePatch(sceneId, ops)
      const committed = prepared.commit()
      return {
        sceneId: committed.sceneId,
        revision: committed.revision,
        previousRevision: committed.previousRevision,
        payload: prepared.payload,
        previousPayload: prepared.previousPayload,
      }
    },

    resolveRevision(
      sceneId: string,
      revision?: number,
    ): {
      revision: number
      payload: ResolvedScenePayload
      availableRevisions: number[]
    } {
      const record = getRecord(sceneId)
      const availableRevisions = record.revisions.map((r) => r.revision)
      const target =
        revision === undefined
          ? record.revisions.at(-1)
          : record.revisions.find((r) => r.revision === revision)

      if (!target) {
        throw new SceneStoreError(
          `Scene "${sceneId}" に revision ${revision} は存在しません。保持中のリビジョン: [${availableRevisions.join(", ")}]`,
        )
      }

      return {
        revision: target.revision,
        availableRevisions,
        payload: {
          baseSource: resolveSource(target.baseSource),
          ops: resolveOps(target.ops),
          upAxis: record.upAxis,
          unitLabel: record.unitLabel,
        },
      }
    },

    resolveOneShot(
      source: SceneSource,
      upAxis: UpAxis = "auto",
      unitLabel?: string,
    ): ResolvedScenePayload {
      return {
        baseSource: resolveSource(source),
        ops: [],
        upAxis,
        unitLabel,
      }
    },

    stats() {
      pruneExpired()
      return { count: scenes.size }
    },
  }
}

export type SceneStore = ReturnType<typeof createSceneStore>
