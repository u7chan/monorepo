export type Vec3 = [number, number, number]

export type ModelFormat = "glb" | "gltf" | "obj" | "stl"

export type UpAxis = "y" | "z" | "auto"

export type TransformSpec = {
  position?: Vec3
  rotationDeg?: Vec3
  scale?: Vec3 | number
}

export type MaterialSpec = {
  color?: string
  opacity?: number
  roughness?: number
  metalness?: number
}

export type InlineMeshData = {
  name?: string
  positions: number[]
  indices?: number[]
  normals?: number[]
  colors?: number[]
  material?: MaterialSpec
  transform?: TransformSpec
}

export type PrimitiveItem = {
  name?: string
  shape: "box" | "sphere" | "cylinder" | "cone" | "capsule" | "plane"
  size?: Vec3
  radius?: number
  height?: number
  segments?: number
  transform?: TransformSpec
  material?: MaterialSpec
}

export type SceneSource =
  | { kind: "asset"; assetId: string; format?: ModelFormat }
  | { kind: "base64"; format: ModelFormat; data: string }
  | { kind: "mesh"; mesh: InlineMeshData }
  | { kind: "primitives"; items: PrimitiveItem[] }
  | { kind: "local_file"; path: string; format?: ModelFormat }

export type ResolvedSource =
  | { kind: "binary"; format: ModelFormat; dataBase64: string }
  | { kind: "mesh"; mesh: InlineMeshData }
  | { kind: "primitives"; items: PrimitiveItem[] }

export type VertexPatch = {
  index: number
  position?: Vec3
  delta?: Vec3
}

export type PatchOp =
  | {
      op: "upsert_node"
      name: string
      source: SceneSource
      transform?: TransformSpec
    }
  | { op: "remove_node"; name: string }
  | {
      op: "set_transform"
      name: string
      position?: Vec3
      rotationDeg?: Vec3
      scale?: Vec3 | number
    }
  | { op: "patch_vertices"; name: string; updates: VertexPatch[] }
  | {
      op: "set_material"
      name: string
      color?: string
      opacity?: number
      roughness?: number
      metalness?: number
    }
  | { op: "replace_scene"; source: SceneSource }

export type ResolvedPatchOp =
  | {
      op: "upsert_node"
      name: string
      source: ResolvedSource
      transform?: TransformSpec
    }
  | { op: "remove_node"; name: string }
  | {
      op: "set_transform"
      name: string
      position?: Vec3
      rotationDeg?: Vec3
      scale?: Vec3 | number
    }
  | { op: "patch_vertices"; name: string; updates: VertexPatch[] }
  | {
      op: "set_material"
      name: string
      color?: string
      opacity?: number
      roughness?: number
      metalness?: number
    }

export type ResolvedScenePayload = {
  baseSource: ResolvedSource
  ops: ResolvedPatchOp[]
  upAxis: UpAxis
  unitLabel?: string
}

export type CameraPreset =
  | "front"
  | "back"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "iso_fr"
  | "iso_fl"
  | "iso_br"
  | "iso_bl"

export type ViewBundle = "sheet_4" | "ortho_6" | "turnaround_4" | "single_iso"

export type CameraProjection = "perspective" | "orthographic"

export type CameraViewBase = {
  label?: string
  projection?: CameraProjection
  fovDeg?: number
  focusNode?: string
  padding?: number
  zoom?: number
}

export type CameraViewSpec = CameraViewBase &
  (
    | { kind: "preset"; preset: CameraPreset }
    | {
        kind: "orbit"
        azimuthDeg: number
        elevationDeg: number
        distance?: number
        target?: Vec3
      }
    | {
        kind: "explicit"
        position: Vec3
        target?: Vec3
        up?: Vec3
      }
  )

export type RenderMode =
  "pbr" | "clay" | "wireframe" | "backface" | "normals" | "xray"

export type BackgroundMode = "neutral" | "dark" | "light"

export type OverlayOptions = {
  grid?: boolean
  axes?: boolean
  labels?: boolean
  bbox?: boolean
  highlightNodes?: string[]
}

export type DiffMode = "ghost_overlay" | "side_by_side"

export type ImageFormat = "webp" | "jpeg" | "png"

export type ImageOptions = {
  width?: number
  height?: number
  maxDimension?: number
  format?: ImageFormat
  quality?: number
}

export type BoundsInfo = {
  min: Vec3
  max: Vec3
  size: Vec3
  center: Vec3
}

export type NodeSummary = {
  name: string
  triangleCount: number
  vertexCount: number
  size: Vec3
  center: Vec3
}

export type SceneSummary = {
  appliedUpAxis: "y" | "z"
  bounds: BoundsInfo
  stats: {
    nodeCount: number
    meshCount: number
    vertexCount: number
    triangleCount: number
  }
  nodes: NodeSummary[]
  warnings: string[]
}

export type InspectCheck =
  "bounds" | "normals" | "degenerate" | "hierarchy" | "intersections" | "scale"

export type InspectResult = {
  summary: SceneSummary
  nodeFilter?: string
  checks: {
    bounds?: BoundsInfo
    scale?: {
      maxExtent: number
      minPositiveExtent: number
      belowGroundY: boolean
      warnings: string[]
    }
    degenerate?: {
      degenerateTriangleCount: number
      affectedNodes: string[]
    }
    normals?: {
      missingNormalNodes: string[]
      invalidNormalCount: number
      inwardFacingEstimateRatio: number
    }
    hierarchy?: Array<{
      name: string
      parent: string | null
      mesh: boolean
      triangleCount: number
    }>
    intersections?: Array<{
      nodeA: string
      nodeB: string
      overlapSize: Vec3
    }>
  }
}

export type ResolvedCameraInfo = {
  label: string
  projection: CameraProjection
  position: Vec3
  target: Vec3
  fovDeg?: number
  clipped: boolean
}

export type ViewportRenderJob = {
  scene: ResolvedScenePayload
  compareScene?: ResolvedScenePayload
  diffMode?: DiffMode
  views: CameraViewSpec[]
  layout: "sheet" | "separate"
  renderMode: RenderMode
  background: BackgroundMode
  overlays: Required<OverlayOptions>
  image: Required<ImageOptions>
  maxTriangles: number
}

export type ViewportRenderOutput = {
  images: Array<{
    dataBase64: string
    mimeType: string
    width: number
    height: number
    label?: string
  }>
  cameras: ResolvedCameraInfo[]
  summary: SceneSummary
  diff?: {
    mode: DiffMode
    changedPixelRatio: number
    bboxSizeDelta: Vec3
    vertexCountDelta: number
    triangleCountDelta: number
  }
}

export type ViewportInspectJob = {
  scene: ResolvedScenePayload
  nodeName?: string
  checks: InspectCheck[]
  maxTriangles: number
}
