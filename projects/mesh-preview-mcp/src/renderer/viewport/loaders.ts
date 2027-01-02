import * as THREE from "three"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js"
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js"
import type {
  InlineMeshData,
  MaterialSpec,
  PrimitiveItem,
  ResolvedPatchOp,
  ResolvedScenePayload,
  ResolvedSource,
  TransformSpec,
} from "../../shared/types"

const DEFAULT_PALETTE = [
  0x5b8def, 0x4ecdc4, 0xf7b267, 0x9b89b3, 0x70c1b3, 0xf28482,
]

const TEXTURE_KEYS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "alphaMap",
  "bumpMap",
  "displacementMap",
  "envMap",
  "lightMap",
] as const

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function collectMaterialTextures(
  mat: THREE.Material,
  target: Set<THREE.Texture>,
) {
  const record = mat as unknown as Record<string, unknown>
  for (const key of TEXTURE_KEYS) {
    const value = record[key]
    if (value instanceof THREE.Texture) {
      target.add(value)
    }
  }
}

export function disposeUnusedMaterials(
  root: THREE.Object3D,
  candidates: Iterable<THREE.Material>,
) {
  const activeMaterials = new Set<THREE.Material>()
  const activeTextures = new Set<THREE.Texture>()

  root.traverse((obj) => {
    if (!(
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.Points
    )) {
      return
    }
    const mats = Array.isArray(obj.material)
      ? obj.material
      : obj.material
        ? [obj.material]
        : []
    for (const mat of mats) {
      activeMaterials.add(mat)
      collectMaterialTextures(mat, activeTextures)
    }
  })

  const texturesToDispose = new Set<THREE.Texture>()
  const uniqueCandidates = new Set(candidates)
  for (const mat of uniqueCandidates) {
    if (activeMaterials.has(mat)) continue
    collectMaterialTextures(mat, texturesToDispose)
    mat.dispose()
  }
  for (const tex of texturesToDispose) {
    if (!activeTextures.has(tex)) {
      tex.dispose()
    }
  }
}

function applyTransform(obj: THREE.Object3D, transform?: TransformSpec) {
  if (!transform) return
  if (transform.position) {
    obj.position.set(
      transform.position[0],
      transform.position[1],
      transform.position[2],
    )
  }
  if (transform.rotationDeg) {
    obj.rotation.set(
      THREE.MathUtils.degToRad(transform.rotationDeg[0]),
      THREE.MathUtils.degToRad(transform.rotationDeg[1]),
      THREE.MathUtils.degToRad(transform.rotationDeg[2]),
    )
  }
  if (transform.scale !== undefined) {
    if (typeof transform.scale === "number") {
      obj.scale.setScalar(transform.scale)
    } else {
      obj.scale.set(transform.scale[0], transform.scale[1], transform.scale[2])
    }
  }
}

function createStandardMaterial(
  spec?: MaterialSpec,
  fallbackColor = 0xb8c4d4,
  vertexColors = false,
): THREE.MeshStandardMaterial {
  const opacity = spec?.opacity ?? 1
  return new THREE.MeshStandardMaterial({
    color: vertexColors
      ? 0xffffff
      : new THREE.Color(spec?.color ?? fallbackColor),
    roughness: spec?.roughness ?? 0.55,
    metalness: spec?.metalness ?? 0.1,
    opacity,
    transparent: opacity < 1,
    vertexColors,
  })
}

function buildInlineMesh(meshData: InlineMeshData): THREE.Mesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(meshData.positions, 3),
  )

  if (meshData.indices && meshData.indices.length > 0) {
    geometry.setIndex(meshData.indices)
  }
  if (
    meshData.normals &&
    meshData.normals.length === meshData.positions.length
  ) {
    geometry.setAttribute(
      "normal",
      new THREE.Float32BufferAttribute(meshData.normals, 3),
    )
  } else {
    geometry.computeVertexNormals()
  }

  let hasVertexColors = false
  if (meshData.colors && meshData.colors.length === meshData.positions.length) {
    geometry.setAttribute(
      "color",
      new THREE.Float32BufferAttribute(meshData.colors, 3),
    )
    hasVertexColors = true
  }

  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()

  const material = createStandardMaterial(
    meshData.material,
    0x6c9bd2,
    hasVertexColors,
  )
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = meshData.name ?? "mesh_0"
  applyTransform(mesh, meshData.transform)
  return mesh
}

function buildPrimitiveGeometry(item: PrimitiveItem): THREE.BufferGeometry {
  const seg = item.segments ?? 24
  switch (item.shape) {
    case "box": {
      const [w, h, d] = item.size ?? [1, 1, 1]
      return new THREE.BoxGeometry(w, h, d)
    }
    case "sphere": {
      return new THREE.SphereGeometry(
        item.radius ?? 0.5,
        seg,
        Math.max(8, Math.floor(seg * 0.75)),
      )
    }
    case "cylinder": {
      return new THREE.CylinderGeometry(
        item.radius ?? 0.5,
        item.radius ?? 0.5,
        item.height ?? 1,
        seg,
      )
    }
    case "cone": {
      return new THREE.ConeGeometry(item.radius ?? 0.5, item.height ?? 1, seg)
    }
    case "capsule": {
      const r = item.radius ?? 0.35
      const h = item.height ?? 0.8
      return new THREE.CapsuleGeometry(r, h, 8, seg)
    }
    case "plane": {
      const [w, h] = item.size ?? [2, 2, 1]
      return new THREE.PlaneGeometry(w, h)
    }
  }
}

function buildPrimitivesGroup(items: PrimitiveItem[]): THREE.Group {
  const group = new THREE.Group()
  group.name = "primitives_root"
  items.forEach((item, index) => {
    const geometry = buildPrimitiveGeometry(item)
    const fallbackColor =
      DEFAULT_PALETTE[index % DEFAULT_PALETTE.length] ?? 0x5b8def
    const material = createStandardMaterial(item.material, fallbackColor)
    if (item.shape === "plane") {
      material.side = THREE.DoubleSide
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = item.name ?? `${item.shape}_${index}`
    applyTransform(mesh, item.transform)
    group.add(mesh)
  })
  return group
}

async function loadResolvedSource(
  source: ResolvedSource,
): Promise<THREE.Object3D> {
  if (source.kind === "mesh") {
    return buildInlineMesh(source.mesh)
  }
  if (source.kind === "primitives") {
    return buildPrimitivesGroup(source.items)
  }

  const bytes = base64ToUint8Array(source.dataBase64)
  switch (source.format) {
    case "glb":
    case "gltf": {
      const loader = new GLTFLoader()
      const data: ArrayBuffer | string =
        source.format === "glb"
          ? bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            )
          : new TextDecoder().decode(bytes)
      const gltf = await new Promise<{ scene: THREE.Group }>(
        (resolve, reject) => {
          loader.parse(data, "", resolve, reject)
        },
      )
      return gltf.scene
    }
    case "obj": {
      const loader = new OBJLoader()
      const text = new TextDecoder().decode(bytes)
      const obj = loader.parse(text)
      obj.traverse((child) => {
        if (child instanceof THREE.Mesh && !child.material) {
          child.material = createStandardMaterial(undefined, 0xb8c4d4)
        }
      })
      return obj
    }
    case "stl": {
      const loader = new STLLoader()
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      )
      const geometry = loader.parse(buffer)
      if (!geometry.getAttribute("normal")) {
        geometry.computeVertexNormals()
      }
      const mesh = new THREE.Mesh(
        geometry,
        createStandardMaterial(undefined, 0xb8c4d4),
      )
      mesh.name = "stl_mesh"
      return mesh
    }
  }
}

function ensureMeshNames(root: THREE.Object3D) {
  let unnamedIndex = 0
  const usedNames = new Set<string>()
  root.traverse((obj) => {
    if (obj.name && obj.name.trim().length > 0) {
      usedNames.add(obj.name)
    }
  })
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      (!obj.name || obj.name.trim().length === 0)
    ) {
      let candidate = `mesh_${unnamedIndex++}`
      while (usedNames.has(candidate)) {
        candidate = `mesh_${unnamedIndex++}`
      }
      obj.name = candidate
      usedNames.add(candidate)
    }
  })
}

function collectNodeNames(root: THREE.Object3D): string[] {
  const names: string[] = []
  root.traverse((obj) => {
    if (obj !== root && obj.name) {
      names.push(obj.name)
    }
  })
  return [...new Set(names)]
}

function findNodeOrThrow(root: THREE.Object3D, name: string): THREE.Object3D {
  const found = root.getObjectByName(name)
  if (!found || found === root) {
    const available = collectNodeNames(root)
    throw new Error(
      `Node "${name}" not found. Available nodes: [${available.join(", ")}]`,
    )
  }
  return found
}

async function applyPatchOp(root: THREE.Group, op: ResolvedPatchOp) {
  switch (op.op) {
    case "upsert_node": {
      const existing = root.getObjectByName(op.name)
      if (existing && existing !== root) {
        existing.parent?.remove(existing)
        disposeObject3D(existing)
      }
      const loaded = await loadResolvedSource(op.source)
      loaded.name = op.name
      applyTransform(loaded, op.transform)
      root.add(loaded)
      return
    }
    case "remove_node": {
      const target = findNodeOrThrow(root, op.name)
      target.parent?.remove(target)
      disposeObject3D(target)
      return
    }
    case "set_transform": {
      const target = findNodeOrThrow(root, op.name)
      applyTransform(target, {
        position: op.position,
        rotationDeg: op.rotationDeg,
        scale: op.scale,
      })
      return
    }
    case "patch_vertices": {
      const target = findNodeOrThrow(root, op.name)
      let mesh: THREE.Mesh | null = null
      if (target instanceof THREE.Mesh) {
        mesh = target
      } else {
        target.traverse((child) => {
          if (!mesh && child instanceof THREE.Mesh) mesh = child
        })
      }
      if (!mesh) {
        throw new Error(`Node "${op.name}" にメッシュジオメトリがありません。`)
      }
      const posAttr = mesh.geometry.getAttribute("position")
      if (!(posAttr instanceof THREE.BufferAttribute)) {
        throw new Error(`Node "${op.name}" に position 属性がありません。`)
      }
      for (const update of op.updates) {
        if (update.index < 0 || update.index >= posAttr.count) {
          throw new Error(
            `Node "${op.name}" の頂点インデックス ${update.index} が範囲外です (0..${posAttr.count - 1})。`,
          )
        }
        const cx = posAttr.getX(update.index)
        const cy = posAttr.getY(update.index)
        const cz = posAttr.getZ(update.index)
        const nx = update.position
          ? update.position[0]
          : cx + (update.delta?.[0] ?? 0)
        const ny = update.position
          ? update.position[1]
          : cy + (update.delta?.[1] ?? 0)
        const nz = update.position
          ? update.position[2]
          : cz + (update.delta?.[2] ?? 0)
        posAttr.setXYZ(update.index, nx, ny, nz)
      }
      posAttr.needsUpdate = true
      mesh.geometry.computeVertexNormals()
      mesh.geometry.computeBoundingBox()
      mesh.geometry.computeBoundingSphere()
      return
    }
    case "set_material": {
      const target = findNodeOrThrow(root, op.name)
      const previousMaterials: THREE.Material[] = []
      target.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        const materials = Array.isArray(child.material)
          ? child.material
          : [child.material]
        previousMaterials.push(...materials)
        const updated = materials.map((mat) => {
          const cloned =
            mat instanceof THREE.MeshStandardMaterial
              ? mat.clone()
              : createStandardMaterial(undefined, 0xb8c4d4)
          if (op.color !== undefined) cloned.color.set(op.color)
          if (op.opacity !== undefined) {
            cloned.opacity = op.opacity
            cloned.transparent = op.opacity < 1
          }
          if (op.roughness !== undefined) cloned.roughness = op.roughness
          if (op.metalness !== undefined) cloned.metalness = op.metalness
          return cloned
        })
        child.material = updated.length === 1 ? updated[0]! : updated
      })
      disposeUnusedMaterials(root, previousMaterials)
      return
    }
  }
}

export function countTriangles(root: THREE.Object3D): number {
  let triangles = 0
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    const geom = obj.geometry
    const idx = geom.getIndex()
    if (idx) {
      triangles += Math.floor(idx.count / 3)
    } else {
      const pos = geom.getAttribute("position")
      if (pos) triangles += Math.floor(pos.count / 3)
    }
  })
  return triangles
}

export function resolveUpAxis(payload: ResolvedScenePayload): "y" | "z" {
  if (payload.upAxis !== "auto") return payload.upAxis
  if (
    payload.baseSource.kind === "binary" &&
    payload.baseSource.format === "stl"
  ) {
    return "z"
  }
  return "y"
}

export async function buildSceneGraph(
  payload: ResolvedScenePayload,
  maxTriangles: number,
): Promise<{ root: THREE.Group; appliedUpAxis: "y" | "z" }> {
  const appliedUpAxis = resolveUpAxis(payload)
  const contentRoot = new THREE.Group()
  contentRoot.name = "__scene_content__"
  const root = new THREE.Group()
  root.name = "__scene_root__"
  root.add(contentRoot)

  try {
    const baseObject = await loadResolvedSource(payload.baseSource)
    contentRoot.add(baseObject)
    ensureMeshNames(contentRoot)

    for (const op of payload.ops) {
      await applyPatchOp(contentRoot, op)
      ensureMeshNames(contentRoot)
    }

    if (appliedUpAxis === "z") {
      contentRoot.rotation.x = -Math.PI / 2
    }
    root.updateMatrixWorld(true)

    const totalTriangles = countTriangles(root)
    if (totalTriangles > maxTriangles) {
      throw new Error(
        `総三角形数 (${totalTriangles}) が上限 (${maxTriangles}) を超えています。`,
      )
    }

    return { root, appliedUpAxis }
  } catch (error) {
    disposeObject3D(root)
    throw error
  }
}

export function disposeObject3D(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()

  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.Points
    ) {
      if (obj.geometry) geometries.add(obj.geometry)
      const mats = Array.isArray(obj.material)
        ? obj.material
        : obj.material
          ? [obj.material]
          : []
      for (const mat of mats) {
        materials.add(mat)
        collectMaterialTextures(mat, textures)
      }
    }
  })

  for (const geom of geometries) geom.dispose()
  for (const mat of materials) mat.dispose()
  for (const tex of textures) tex.dispose()
}
