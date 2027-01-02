import type { McpServer } from "@modelcontextprotocol/server"
import type { RendererPool } from "../renderer/pool"
import type { InspectCheck, Vec3 } from "../shared/types"
import { expandViewBundle } from "../shared/views"
import { AssetStoreError } from "../store/assetStore"
import { type SceneStore, SceneStoreError } from "../store/sceneStore"
import {
  inspectGeometryInputSchema,
  renderPreviewInputSchema,
  sceneLoadInputSchema,
  scenePatchInputSchema,
} from "./schemas"

const ALL_INSPECT_CHECKS: InspectCheck[] = [
  "bounds",
  "normals",
  "degenerate",
  "hierarchy",
  "intersections",
  "scale",
]

type RegisterToolsOptions = {
  sceneStore: SceneStore
  renderer: RendererPool
  maxTriangles: number
}

function errorMessageOf(error: unknown): string {
  if (error instanceof SceneStoreError || error instanceof AssetStoreError) {
    return error.message
  }
  if (error instanceof Error) {
    return error.message.replace(/^page\.evaluate:\s*(Error:\s*)?/, "").trim()
  }
  return String(error)
}

function toolError(prefix: string, error: unknown) {
  return {
    content: [
      { type: "text" as const, text: `${prefix}: ${errorMessageOf(error)}` },
    ],
    isError: true,
  }
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

export function registerTools(
  server: McpServer,
  { sceneStore, renderer, maxTriangles }: RegisterToolsOptions,
) {
  server.registerTool(
    "scene_load",
    {
      description:
        "3D モデル（assetId / インライン頂点 / プリミティブ / base64）をシーンとして読み込み、sceneId・ノード一覧・BBox・簡易異常サマリを返す。反復修正や差分比較の起点に使う。",
      inputSchema: sceneLoadInputSchema,
    },
    async (input) => {
      const execute = async () => {
        const prepared = sceneStore.prepareLoad({
          sceneId: input.sceneId,
          source: input.source,
          upAxis: input.upAxis,
          unitLabel: input.unitLabel,
        })
        const inspected = await renderer.inspect({
          scene: prepared.payload,
          checks: ["bounds", "scale"],
          maxTriangles,
        })
        const committed = prepared.commit()
        const body = {
          sceneId: committed.sceneId,
          revision: committed.revision,
          ...inspected.summary,
        }
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(body, null, 2) },
          ],
        }
      }
      try {
        return input.sceneId
          ? await sceneStore.runExclusive(input.sceneId, execute)
          : await execute()
      } catch (error) {
        return toolError("シーンの読み込みに失敗しました", error)
      }
    },
  )

  server.registerTool(
    "scene_patch",
    {
      description:
        "既存シーンへ差分パッチ（ノード追加/削除、Transform 変更、頂点インデックス更新、マテリアル変更、全体置換）を適用して新リビジョンを発行する。直前リビジョンとの比較は render_preview の diffWith で行える。",
      inputSchema: scenePatchInputSchema,
    },
    async (input) => {
      try {
        return await sceneStore.runExclusive(input.sceneId, async () => {
          const prepared = sceneStore.preparePatch(input.sceneId, input.ops)
          const [prevInspected, nextInspected] = await Promise.all([
            renderer.inspect({
              scene: prepared.previousPayload,
              checks: ["bounds"],
              maxTriangles,
            }),
            renderer.inspect({
              scene: prepared.payload,
              checks: ["bounds", "scale"],
              maxTriangles,
            }),
          ])
          const committed = prepared.commit()
          const bboxSizeDelta: Vec3 = [
            round4(
              nextInspected.summary.bounds.size[0] -
                prevInspected.summary.bounds.size[0],
            ),
            round4(
              nextInspected.summary.bounds.size[1] -
                prevInspected.summary.bounds.size[1],
            ),
            round4(
              nextInspected.summary.bounds.size[2] -
                prevInspected.summary.bounds.size[2],
            ),
          ]
          const body = {
            sceneId: committed.sceneId,
            revision: committed.revision,
            previousRevision: committed.previousRevision,
            bboxSizeDelta,
            vertexCountDelta:
              nextInspected.summary.stats.vertexCount -
              prevInspected.summary.stats.vertexCount,
            triangleCountDelta:
              nextInspected.summary.stats.triangleCount -
              prevInspected.summary.stats.triangleCount,
            ...nextInspected.summary,
          }
          return {
            content: [
              { type: "text" as const, text: JSON.stringify(body, null, 2) },
            ],
          }
        })
      } catch (error) {
        return toolError("シーンの差分適用に失敗しました", error)
      }
    },
  )

  server.registerTool(
    "render_preview",
    {
      description:
        "3D モデルを指定カメラ（プリセット・極座標 Orbit・明示座標・自動フレーミング）でレンダリングし、点検用の画像（既定は 4 面シート 1 枚）と幾何メタデータを返す。sceneId またはワンショットの source を指定できる。diffWith で変更前後の比較描画も可能。",
      inputSchema: renderPreviewInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      try {
        let resolvedRevision: number | undefined
        const scenePayload = input.sceneId
          ? (() => {
              const res = sceneStore.resolveRevision(
                input.sceneId,
                input.revision,
              )
              resolvedRevision = res.revision
              return res.payload
            })()
          : sceneStore.resolveOneShot(
              input.source!,
              input.upAxis ?? "auto",
              input.unitLabel,
            )

        let comparePayload: ReturnType<SceneStore["resolveOneShot"]> | undefined
        let compareRevision: number | undefined
        if (input.diffWith) {
          if (input.diffWith.source) {
            comparePayload = sceneStore.resolveOneShot(
              input.diffWith.source,
              input.upAxis ?? scenePayload.upAxis,
              input.unitLabel ?? scenePayload.unitLabel,
            )
          } else if (input.sceneId) {
            const targetRev =
              input.diffWith.revision ??
              (resolvedRevision && resolvedRevision > 1
                ? resolvedRevision - 1
                : undefined)
            if (!targetRev) {
              return {
                content: [
                  {
                    type: "text",
                    text: "diffWith で比較する前リビジョンが存在しません。diffWith.revision または diffWith.source を指定してください。",
                  },
                ],
                isError: true,
              }
            }
            const cmp = sceneStore.resolveRevision(input.sceneId, targetRev)
            comparePayload = cmp.payload
            compareRevision = cmp.revision
          } else {
            return {
              content: [
                {
                  type: "text",
                  text: "ワンショット描画で diffWith を使う場合は diffWith.source を指定してください。",
                },
              ],
              isError: true,
            }
          }
        }

        const views =
          input.views ?? expandViewBundle(input.viewBundle ?? "sheet_4")
        const rendered = await renderer.render({
          scene: scenePayload,
          compareScene: comparePayload,
          diffMode: input.diffWith?.mode,
          views,
          layout: input.layout ?? "sheet",
          renderMode: input.renderMode ?? "pbr",
          background: input.background ?? "neutral",
          overlays: {
            grid: input.overlays?.grid ?? true,
            axes: input.overlays?.axes ?? true,
            labels: input.overlays?.labels ?? true,
            bbox: input.overlays?.bbox ?? false,
            highlightNodes: input.overlays?.highlightNodes ?? [],
          },
          image: {
            width: input.image?.width ?? 512,
            height: input.image?.height ?? 512,
            maxDimension: input.image?.maxDimension ?? 1280,
            format: input.image?.format ?? "webp",
            quality: input.image?.quality ?? 85,
          },
          maxTriangles,
        })

        const meta = {
          sceneId: input.sceneId,
          revision: resolvedRevision,
          compareRevision,
          renderMode: input.renderMode ?? "pbr",
          images: rendered.images.map((img) => ({
            label: img.label,
            mimeType: img.mimeType,
            width: img.width,
            height: img.height,
          })),
          cameras: rendered.cameras,
          summary: rendered.summary,
          diff: rendered.diff,
        }

        return {
          content: [
            ...rendered.images.map((img) => ({
              type: "image" as const,
              data: img.dataBase64,
              mimeType: img.mimeType,
            })),
            {
              type: "text" as const,
              text: JSON.stringify(meta, null, 2),
            },
          ],
        }
      } catch (error) {
        return toolError("レンダリングに失敗しました", error)
      }
    },
  )

  server.registerTool(
    "inspect_geometry",
    {
      description:
        "シーンの幾何学的異常（BBox、スケール異常、退化三角形、法線・裏向き推定、ノード階層、パーツ間の AABB 干渉）を数値レポートとして返す。",
      inputSchema: inspectGeometryInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      try {
        const resolved = sceneStore.resolveRevision(
          input.sceneId,
          input.revision,
        )
        const inspected = await renderer.inspect({
          scene: resolved.payload,
          nodeName: input.nodeName,
          checks: input.checks ?? ALL_INSPECT_CHECKS,
          maxTriangles,
        })
        const body = {
          sceneId: input.sceneId,
          revision: resolved.revision,
          ...inspected,
        }
        return {
          content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
        }
      } catch (error) {
        return toolError("ジオメトリ検査に失敗しました", error)
      }
    },
  )
}
