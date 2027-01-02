import * as THREE from "three"
import type {
  BoundsInfo,
  InspectCheck,
  InspectResult,
  NodeSummary,
  SceneSummary,
  Vec3,
} from "../../shared/types"

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

function toVec3(v: THREE.Vector3): Vec3 {
  return [round4(v.x), round4(v.y), round4(v.z)]
}

function boxToBoundsInfo(box: THREE.Box3): BoundsInfo {
  if (box.isEmpty()) {
    return {
      min: [0, 0, 0],
      max: [0, 0, 0],
      size: [0, 0, 0],
      center: [0, 0, 0],
    }
  }
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)
  return {
    min: toVec3(box.min),
    max: toVec3(box.max),
    size: toVec3(size),
    center: toVec3(center),
  }
}

function meshTriangleCount(mesh: THREE.Mesh): number {
  const idx = mesh.geometry.getIndex()
  if (idx) return Math.floor(idx.count / 3)
  const pos = mesh.geometry.getAttribute("position")
  return pos ? Math.floor(pos.count / 3) : 0
}

function meshVertexCount(mesh: THREE.Mesh): number {
  const pos = mesh.geometry.getAttribute("position")
  return pos ? pos.count : 0
}

export function buildSceneSummary(
  root: THREE.Object3D,
  appliedUpAxis: "y" | "z",
): SceneSummary {
  root.updateMatrixWorld(true)
  const totalBox = new THREE.Box3().setFromObject(root)
  const bounds = boxToBoundsInfo(totalBox)

  let nodeCount = 0
  let meshCount = 0
  let vertexCount = 0
  let triangleCount = 0
  const nodes: NodeSummary[] = []

  root.traverse((obj) => {
    if (obj === root || obj.name === "__scene_content__") return
    nodeCount++
    if (obj instanceof THREE.Mesh) {
      meshCount++
      const vc = meshVertexCount(obj)
      const tc = meshTriangleCount(obj)
      vertexCount += vc
      triangleCount += tc
      const b = new THREE.Box3().setFromObject(obj)
      const bi = boxToBoundsInfo(b)
      nodes.push({
        name: obj.name || `mesh_${meshCount - 1}`,
        triangleCount: tc,
        vertexCount: vc,
        size: bi.size,
        center: bi.center,
      })
    }
  })

  const warnings: string[] = []
  const maxExtent = Math.max(...bounds.size)
  if (triangleCount === 0) {
    warnings.push("描画可能な三角形メッシュが 0 個です。")
  } else {
    if (maxExtent < 0.01) {
      warnings.push(
        `モデルが極端に小さいです (maxExtent=${round4(maxExtent)})。mm/m 単位ミスの可能性があります。`,
      )
    } else if (maxExtent > 1000) {
      warnings.push(
        `モデルが極端に大きいです (maxExtent=${round4(maxExtent)})。スケール単位を確認してください。`,
      )
    }
    if (bounds.min[1] < -maxExtent * 0.05) {
      warnings.push(
        `モデル底面が床面 (Y=0) より下にあります (minY=${bounds.min[1]})。`,
      )
    }
  }

  return {
    appliedUpAxis,
    bounds,
    stats: { nodeCount, meshCount, vertexCount, triangleCount },
    nodes,
    warnings,
  }
}

export function runGeometryInspection(params: {
  root: THREE.Object3D
  appliedUpAxis: "y" | "z"
  nodeName?: string
  checks: InspectCheck[]
}): InspectResult {
  const { root, appliedUpAxis, nodeName, checks } = params
  const summary = buildSceneSummary(root, appliedUpAxis)

  let targetRoot = root
  if (nodeName) {
    const found = root.getObjectByName(nodeName)
    if (!found) {
      const available = summary.nodes.map((n) => n.name)
      throw new Error(
        `Node "${nodeName}" not found. Available nodes: [${available.join(", ")}]`,
      )
    }
    targetRoot = found
  }

  const checkSet = new Set(checks)
  const meshes: THREE.Mesh[] = []
  targetRoot.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj)
  })

  const targetBox = new THREE.Box3().setFromObject(targetRoot)
  const targetBounds = boxToBoundsInfo(targetBox)
  const result: InspectResult = {
    summary,
    nodeFilter: nodeName,
    checks: {},
  }

  if (checkSet.has("bounds")) {
    result.checks.bounds = targetBounds
  }

  if (checkSet.has("scale")) {
    const extents = targetBounds.size
    const maxExtent = Math.max(...extents)
    const positiveExtents = extents.filter((e) => e > 0)
    const minPositiveExtent =
      positiveExtents.length > 0 ? Math.min(...positiveExtents) : 0
    const warnings: string[] = []
    if (maxExtent > 0 && maxExtent < 0.01) {
      warnings.push("極小スケール (< 0.01)")
    }
    if (maxExtent > 1000) {
      warnings.push("極大スケール (> 1000)")
    }
    if (
      maxExtent > 0 &&
      minPositiveExtent > 0 &&
      maxExtent / minPositiveExtent > 500
    ) {
      warnings.push("極端に細長いまたは薄いアスペクト比 (> 500:1)")
    }
    result.checks.scale = {
      maxExtent: round4(maxExtent),
      minPositiveExtent: round4(minPositiveExtent),
      belowGroundY: targetBounds.min[1] < -1e-4,
      warnings,
    }
  }

  if (checkSet.has("degenerate")) {
    let degenerateTriangleCount = 0
    const affectedNodes = new Set<string>()
    const maxExtent = Math.max(...targetBounds.size)
    const areaEps = maxExtent > 0 ? maxExtent * maxExtent * 1e-10 : 1e-12
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    const ab = new THREE.Vector3()
    const ac = new THREE.Vector3()
    const cross = new THREE.Vector3()

    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute("position")
      if (!pos) continue
      const idx = mesh.geometry.getIndex()
      const triCount = meshTriangleCount(mesh)
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
        a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld)
        b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld)
        c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld)
        ab.subVectors(b, a)
        ac.subVectors(c, a)
        cross.crossVectors(ab, ac)
        const area = cross.length() * 0.5
        if (area <= areaEps) {
          degenerateTriangleCount++
          affectedNodes.add(mesh.name || "unnamed")
        }
      }
    }

    result.checks.degenerate = {
      degenerateTriangleCount,
      affectedNodes: [...affectedNodes],
    }
  }

  if (checkSet.has("normals")) {
    const missingNormalNodes: string[] = []
    let invalidNormalCount = 0
    let totalCheckedFaces = 0
    let inwardFaces = 0
    const maxExtent = Math.max(...targetBounds.size)
    const faceNormalEps = maxExtent > 0 ? maxExtent * maxExtent * 1e-10 : 1e-12
    const centerDistEps = maxExtent > 0 ? maxExtent * 1e-7 : 1e-12

    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    const faceCenter = new THREE.Vector3()
    const faceNormal = new THREE.Vector3()
    const ab = new THREE.Vector3()
    const ac = new THREE.Vector3()

    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute("position")
      if (!pos) continue
      const normalAttr = mesh.geometry.getAttribute("normal")
      if (!normalAttr) {
        missingNormalNodes.push(mesh.name || "unnamed")
      } else {
        for (let i = 0; i < normalAttr.count; i++) {
          const nx = normalAttr.getX(i)
          const ny = normalAttr.getY(i)
          const nz = normalAttr.getZ(i)
          const lenSq = nx * nx + ny * ny + nz * nz
          if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
            invalidNormalCount++
          }
        }
      }

      const meshBox = new THREE.Box3().setFromObject(mesh)
      const meshCenter = new THREE.Vector3()
      meshBox.getCenter(meshCenter)

      const idx = mesh.geometry.getIndex()
      const triCount = meshTriangleCount(mesh)
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
        a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld)
        b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld)
        c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld)
        ab.subVectors(b, a)
        ac.subVectors(c, a)
        faceNormal.crossVectors(ab, ac)
        if (faceNormal.length() <= faceNormalEps) continue
        faceCenter
          .copy(a)
          .add(b)
          .add(c)
          .multiplyScalar(1 / 3)
          .sub(meshCenter)
        if (faceCenter.length() <= centerDistEps) continue
        totalCheckedFaces++
        if (faceNormal.dot(faceCenter) < 0) inwardFaces++
      }
    }

    result.checks.normals = {
      missingNormalNodes,
      invalidNormalCount,
      inwardFacingEstimateRatio:
        totalCheckedFaces > 0 ? round4(inwardFaces / totalCheckedFaces) : 0,
    }
  }

  if (checkSet.has("hierarchy")) {
    const hierarchy: NonNullable<InspectResult["checks"]["hierarchy"]> = []
    targetRoot.traverse((obj) => {
      if (obj === root || obj.name === "__scene_content__") return
      hierarchy.push({
        name: obj.name || "(unnamed)",
        parent:
          obj.parent &&
          obj.parent !== root &&
          obj.parent.name !== "__scene_content__"
            ? obj.parent.name || "(unnamed)"
            : null,
        mesh: obj instanceof THREE.Mesh,
        triangleCount: obj instanceof THREE.Mesh ? meshTriangleCount(obj) : 0,
      })
    })
    result.checks.hierarchy = hierarchy
  }

  if (checkSet.has("intersections")) {
    const boxes = meshes.map((m) => ({
      name: m.name || "unnamed",
      box: new THREE.Box3().setFromObject(m),
    }))
    const eps = Math.max(1e-5, Math.max(...targetBounds.size) * 1e-4)
    const intersections: NonNullable<InspectResult["checks"]["intersections"]> =
      []
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!
        const b = boxes[j]!
        if (!a.box.intersectsBox(b.box)) continue
        const overlapX =
          Math.min(a.box.max.x, b.box.max.x) -
          Math.max(a.box.min.x, b.box.min.x)
        const overlapY =
          Math.min(a.box.max.y, b.box.max.y) -
          Math.max(a.box.min.y, b.box.min.y)
        const overlapZ =
          Math.min(a.box.max.z, b.box.max.z) -
          Math.max(a.box.min.z, b.box.min.z)
        if (overlapX > eps && overlapY > eps && overlapZ > eps) {
          intersections.push({
            nodeA: a.name,
            nodeB: b.name,
            overlapSize: [round4(overlapX), round4(overlapY), round4(overlapZ)],
          })
        }
      }
    }
    result.checks.intersections = intersections
  }

  return result
}
