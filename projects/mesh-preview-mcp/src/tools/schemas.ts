import * as z from "zod/v4"

const vec3Schema = z.tuple([z.number(), z.number(), z.number()])

const modelFormatSchema = z.enum(["glb", "gltf", "obj", "stl"])

const upAxisSchema = z.enum(["y", "z", "auto"])

const transformSchema = z.object({
  position: vec3Schema.optional().describe("位置 [x, y, z]"),
  rotationDeg: vec3Schema.optional().describe("オイラー回転（度）[x, y, z]"),
  scale: z
    .union([vec3Schema, z.number().positive()])
    .optional()
    .describe("スケール（単一倍率または [x, y, z]）"),
})

const materialSchema = z.object({
  color: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("CSSカラー（例: #4f8cff）"),
  opacity: z.number().min(0).max(1).optional().describe("不透明度 (0-1)"),
  roughness: z.number().min(0).max(1).optional().describe("粗さ (0-1)"),
  metalness: z.number().min(0).max(1).optional().describe("金属度 (0-1)"),
})

const inlineMeshSchema = z.object({
  name: z.string().trim().min(1).optional().describe("メッシュ名"),
  positions: z
    .array(z.number().finite())
    .min(9)
    .refine((arr) => arr.length % 3 === 0, {
      message: "positions の要素数は 3 の倍数にしてください",
    })
    .describe("頂点座標のフラット配列 [x0, y0, z0, x1, y1, z1, ...]"),
  indices: z
    .array(z.number().int().nonnegative())
    .min(3)
    .refine((arr) => arr.length % 3 === 0, {
      message: "indices の要素数は 3 の倍数（三角形）にしてください",
    })
    .optional()
    .describe(
      "三角形インデックス配列（省略時は 3 頂点ごとの非インデックス面）",
    ),
  normals: z
    .array(z.number().finite())
    .refine((arr) => arr.length % 3 === 0, {
      message: "normals の要素数は 3 の倍数にしてください",
    })
    .optional()
    .describe("頂点法線配列（省略時は自動計算）"),
  colors: z
    .array(z.number().min(0).max(1))
    .refine((arr) => arr.length % 3 === 0, {
      message: "colors の要素数は 3 の倍数 (r,g,b) にしてください",
    })
    .optional()
    .describe("頂点カラー配列 [r, g, b, ...] (0-1)"),
  material: materialSchema.optional(),
  transform: transformSchema.optional(),
})

const primitiveItemSchema = z.object({
  name: z.string().trim().min(1).optional(),
  shape: z.enum(["box", "sphere", "cylinder", "cone", "capsule", "plane"]),
  size: vec3Schema.optional().describe("box/plane の幅・高さ・奥行 [w, h, d]"),
  radius: z
    .number()
    .positive()
    .optional()
    .describe("sphere/cylinder/cone/capsule の半径"),
  height: z
    .number()
    .positive()
    .optional()
    .describe("cylinder/cone/capsule の高さ"),
  segments: z.number().int().min(3).max(128).optional().describe("分割数"),
  transform: transformSchema.optional(),
  material: materialSchema.optional(),
})

export const sceneSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("asset"),
    assetId: z
      .string()
      .trim()
      .min(1)
      .describe("POST /api/assets で取得した assetId"),
    format: modelFormatSchema
      .optional()
      .describe("フォーマット（省略時はアップロード時の判定を使用）"),
  }),
  z.object({
    kind: z.literal("base64"),
    format: modelFormatSchema.describe("モデル形式 (glb/gltf/obj/stl)"),
    data: z
      .string()
      .min(1)
      .describe("Base64 エンコードされたモデルデータ（小サイズ向け）"),
  }),
  z.object({
    kind: z.literal("mesh"),
    mesh: inlineMeshSchema.describe("インライン頂点メッシュデータ"),
  }),
  z.object({
    kind: z.literal("primitives"),
    items: z
      .array(primitiveItemSchema)
      .min(1)
      .max(500)
      .describe("プリミティブ図形の配列"),
  }),
  z.object({
    kind: z.literal("local_file"),
    path: z
      .string()
      .trim()
      .min(1)
      .describe("許可ディレクトリ内のローカルファイルパス（既定無効）"),
    format: modelFormatSchema.optional(),
  }),
])

const cameraPresetSchema = z.enum([
  "front",
  "back",
  "left",
  "right",
  "top",
  "bottom",
  "iso_fr",
  "iso_fl",
  "iso_br",
  "iso_bl",
])

const cameraViewBaseFields = {
  label: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("パネル左上に表示するラベル"),
  projection: z
    .enum(["perspective", "orthographic"])
    .optional()
    .describe(
      "投影方式（6面プリセットは既定 orthographic、その他は perspective）",
    ),
  fovDeg: z
    .number()
    .min(5)
    .max(120)
    .optional()
    .describe("視野角（度、既定 40）"),
  focusNode: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("このノードを基準に自動フレーミング"),
  padding: z.number().min(0).max(2).optional().describe("余白率（既定 0.15）"),
  zoom: z
    .number()
    .min(0.1)
    .max(20)
    .optional()
    .describe("拡大率（>1 で寄り、<1 で引き、既定 1.0）"),
}

export const cameraViewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("preset"),
    preset: cameraPresetSchema.describe("標準視点プリセット"),
    ...cameraViewBaseFields,
  }),
  z.object({
    kind: z.literal("orbit"),
    azimuthDeg: z
      .number()
      .min(-360)
      .max(360)
      .describe("方位角（度）。0=正面(+Z), 90=右(+X), 180=背面(-Z)"),
    elevationDeg: z
      .number()
      .min(-89)
      .max(89)
      .describe("仰角（度）。0=水平, 正=見下ろし, 負=見上げ"),
    distance: z
      .number()
      .positive()
      .optional()
      .describe("カメラ距離（省略時は自動フレーミング）"),
    target: vec3Schema
      .optional()
      .describe("注視点 [x, y, z]（省略時は対象の中心）"),
    ...cameraViewBaseFields,
  }),
  z.object({
    kind: z.literal("explicit"),
    position: vec3Schema.describe("カメラ座標 [x, y, z]"),
    target: vec3Schema
      .optional()
      .describe("注視点 [x, y, z]（省略時は対象の中心）"),
    up: vec3Schema.optional().describe("上方向ベクトル（既定 [0, 1, 0]）"),
    ...cameraViewBaseFields,
  }),
])

export const sceneLoadInputSchema = z.object({
  sceneId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe("既存 ID を指定すると新リビジョンとして上書き"),
  source: sceneSourceSchema.describe("読み込む 3D モデルソース"),
  upAxis: upAxisSchema
    .optional()
    .describe("入力モデルの座標系（既定 auto: glb/gltf は y、stl は z）"),
  unitLabel: z
    .string()
    .trim()
    .min(1)
    .max(16)
    .optional()
    .describe("グリッド凡例の単位ラベル（例: m, cm, mm）"),
})

const vertexPatchSchema = z
  .object({
    index: z.number().int().nonnegative().describe("変更する頂点インデックス"),
    position: vec3Schema.optional().describe("絶対座標 [x, y, z]"),
    delta: vec3Schema.optional().describe("現在座標への加算値 [dx, dy, dz]"),
  })
  .refine((v) => v.position !== undefined || v.delta !== undefined, {
    message: "position または delta のいずれかを指定してください",
  })

export const patchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("upsert_node"),
    name: z.string().trim().min(1).describe("追加または差し替えるノード名"),
    source: sceneSourceSchema,
    transform: transformSchema.optional(),
  }),
  z.object({
    op: z.literal("remove_node"),
    name: z.string().trim().min(1).describe("削除するノード名"),
  }),
  z.object({
    op: z.literal("set_transform"),
    name: z.string().trim().min(1).describe("対象ノード名"),
    position: vec3Schema.optional(),
    rotationDeg: vec3Schema.optional(),
    scale: z.union([vec3Schema, z.number().positive()]).optional(),
  }),
  z.object({
    op: z.literal("patch_vertices"),
    name: z.string().trim().min(1).describe("頂点を更新するメッシュノード名"),
    updates: z.array(vertexPatchSchema).min(1).max(20_000),
  }),
  z.object({
    op: z.literal("set_material"),
    name: z.string().trim().min(1).describe("対象ノード名"),
    color: z.string().trim().min(1).optional(),
    opacity: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
    metalness: z.number().min(0).max(1).optional(),
  }),
  z.object({
    op: z.literal("replace_scene"),
    source: sceneSourceSchema.describe("シーン全体を新ソースで置換"),
  }),
])

export const scenePatchInputSchema = z.object({
  sceneId: z.string().trim().min(1).describe("対象シーン ID"),
  ops: z
    .array(patchOpSchema)
    .min(1)
    .max(200)
    .describe("適用する差分操作の配列"),
})

export const renderPreviewInputSchema = z
  .object({
    sceneId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("scene_load で作成したシーン ID"),
    revision: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("描画するリビジョン番号（省略時は最新）"),
    source: sceneSourceSchema
      .optional()
      .describe("ワンショット描画用の直接ソース（sceneId と排他）"),
    upAxis: upAxisSchema
      .optional()
      .describe("source 直接指定時の座標系（既定 auto）"),
    unitLabel: z.string().trim().min(1).max(16).optional(),

    viewBundle: z
      .enum(["sheet_4", "ortho_6", "turnaround_4", "single_iso"])
      .optional()
      .describe("標準カメラセット（views 未指定時の既定: sheet_4）"),
    views: z
      .array(cameraViewSchema)
      .min(1)
      .max(9)
      .optional()
      .describe("任意のカメラ視点配列（最大 9）"),

    layout: z
      .enum(["sheet", "separate"])
      .optional()
      .describe("複数視点の出力方法（既定 sheet: 1枚のグリッド画像に合成）"),
    renderMode: z
      .enum(["pbr", "clay", "wireframe", "backface", "normals", "xray"])
      .optional()
      .describe("描画モード（既定 pbr。裏表確認は backface、形状確認は clay）"),
    background: z
      .enum(["neutral", "dark", "light"])
      .optional()
      .describe("背景色（既定 neutral）"),

    overlays: z
      .object({
        grid: z
          .boolean()
          .optional()
          .describe("床グリッドとスケール表示（既定 true）"),
        axes: z.boolean().optional().describe("座標軸ギズモ表示（既定 true）"),
        labels: z
          .boolean()
          .optional()
          .describe("カメラ名ラベル表示（既定 true）"),
        bbox: z
          .boolean()
          .optional()
          .describe("バウンディングボックス枠表示（既定 false）"),
        highlightNodes: z
          .array(z.string().trim().min(1))
          .optional()
          .describe("強調表示するノード名"),
      })
      .optional(),

    diffWith: z
      .object({
        revision: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "比較する過去リビジョン番号（sceneId 利用時、省略時は直前リビジョン）",
          ),
        source: sceneSourceSchema.optional().describe("比較元の別ソース"),
        mode: z
          .enum(["ghost_overlay", "side_by_side"])
          .describe(
            "ghost_overlay: 比較元を赤ゴースト重ね描き / side_by_side: 左右比較",
          ),
      })
      .optional(),

    image: z
      .object({
        width: z
          .number()
          .int()
          .min(128)
          .max(1536)
          .optional()
          .describe("単視点の幅 px（既定 512）"),
        height: z
          .number()
          .int()
          .min(128)
          .max(1536)
          .optional()
          .describe("単視点の高さ px（既定 512）"),
        maxDimension: z
          .number()
          .int()
          .min(256)
          .max(2048)
          .optional()
          .describe("シート合成後の長辺上限 px（既定 1280）"),
        format: z
          .enum(["webp", "jpeg", "png"])
          .optional()
          .describe("画像形式（既定 webp）"),
        quality: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("圧縮品質 1-100（既定 85）"),
      })
      .optional(),
  })
  .refine((v) => Boolean(v.sceneId) !== Boolean(v.source), {
    message: "sceneId と source のどちらか一方だけを指定してください",
  })

export const inspectGeometryInputSchema = z.object({
  sceneId: z.string().trim().min(1).describe("検査するシーン ID"),
  revision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("リビジョン番号（省略時は最新）"),
  nodeName: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("特定ノードのみ検査する場合に指定"),
  checks: z
    .array(
      z.enum([
        "bounds",
        "normals",
        "degenerate",
        "hierarchy",
        "intersections",
        "scale",
      ]),
    )
    .min(1)
    .optional()
    .describe("実行する検査項目（省略時は全項目）"),
})
