import * as THREE from "three"
import type {
  CameraPreset,
  CameraProjection,
  CameraViewSpec,
  ResolvedCameraInfo,
  Vec3,
} from "../../shared/types"

const ORTHO_PRESETS = new Set<CameraPreset>([
  "front",
  "back",
  "left",
  "right",
  "top",
  "bottom",
])

const PRESET_VECTORS: Record<
  CameraPreset,
  { dir: Vec3; up: Vec3; label: string }
> = {
  front: { dir: [0, 0, 1], up: [0, 1, 0], label: "FRONT (+Z)" },
  back: { dir: [0, 0, -1], up: [0, 1, 0], label: "BACK (-Z)" },
  right: { dir: [1, 0, 0], up: [0, 1, 0], label: "RIGHT (+X)" },
  left: { dir: [-1, 0, 0], up: [0, 1, 0], label: "LEFT (-X)" },
  top: { dir: [0, 1, 0], up: [0, 0, -1], label: "TOP (+Y)" },
  bottom: { dir: [0, -1, 0], up: [0, 0, 1], label: "BOTTOM (-Y)" },
  iso_fr: { dir: [1, 0.72, 1], up: [0, 1, 0], label: "ISO FR" },
  iso_fl: { dir: [-1, 0.72, 1], up: [0, 1, 0], label: "ISO FL" },
  iso_br: { dir: [1, 0.72, -1], up: [0, 1, 0], label: "ISO BR" },
  iso_bl: { dir: [-1, 0.72, -1], up: [0, 1, 0], label: "ISO BL" },
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function toVec3(v: THREE.Vector3): Vec3 {
  return [round3(v.x), round3(v.y), round3(v.z)]
}

function resolveTargetBounds(
  sceneRoot: THREE.Object3D,
  compareRoot: THREE.Object3D | undefined,
  focusNode: string | undefined,
): THREE.Box3 {
  const box = new THREE.Box3()
  if (focusNode) {
    const targetObj = sceneRoot.getObjectByName(focusNode)
    if (!targetObj) {
      throw new Error(`focusNode "${focusNode}" が見つかりません。`)
    }
    box.expandByObject(targetObj)
    if (compareRoot) {
      const compareTarget = compareRoot.getObjectByName(focusNode)
      if (compareTarget) box.expandByObject(compareTarget)
    }
  } else {
    box.expandByObject(sceneRoot)
    if (compareRoot) box.expandByObject(compareRoot)
  }

  if (box.isEmpty()) {
    box.set(
      new THREE.Vector3(-0.5, -0.5, -0.5),
      new THREE.Vector3(0.5, 0.5, 0.5),
    )
  }
  return box
}

function isBoxClipped(box: THREE.Box3, camera: THREE.Camera): boolean {
  const corners = [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ]

  for (const corner of corners) {
    corner.project(camera)
    if (
      corner.x < -1.02 ||
      corner.x > 1.02 ||
      corner.y < -1.02 ||
      corner.y > 1.02 ||
      corner.z < -1.02 ||
      corner.z > 1.02
    ) {
      return true
    }
  }
  return false
}

export function createCameraForView(params: {
  view: CameraViewSpec
  aspect: number
  sceneRoot: THREE.Object3D
  compareRoot?: THREE.Object3D
}): {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  info: ResolvedCameraInfo
  targetBounds: THREE.Box3
} {
  const { view, aspect, sceneRoot, compareRoot } = params
  const targetBounds = resolveTargetBounds(
    sceneRoot,
    compareRoot,
    view.focusNode,
  )
  const sphere = new THREE.Sphere()
  targetBounds.getBoundingSphere(sphere)
  const radius = Math.max(sphere.radius, 0.001)
  const center = sphere.center.clone()

  const padding = view.padding ?? 0.15
  const zoom = view.zoom ?? 1.0
  const fovDeg = view.fovDeg ?? 40

  const defaultProjection: CameraProjection =
    view.kind === "preset" && ORTHO_PRESETS.has(view.preset)
      ? "orthographic"
      : "perspective"
  const projection = view.projection ?? defaultProjection

  let position: THREE.Vector3
  let target = center.clone()
  let up = new THREE.Vector3(0, 1, 0)
  let label = view.label ?? ""

  const halfFovRad = THREE.MathUtils.degToRad(fovDeg / 2)
  const aspectFactor = aspect < 1 ? 1 / aspect : 1
  const baseFitDistance =
    (radius / Math.sin(halfFovRad)) * (1 + padding) * aspectFactor
  // 正投影では zoom でカメラ距離を縮めると高倍率時にバウンディング球内へ入り near クリップされる
  const fitDistance =
    projection === "orthographic"
      ? Math.max(radius * 2.5, baseFitDistance)
      : baseFitDistance / zoom

  if (view.kind === "preset") {
    const presetInfo = PRESET_VECTORS[view.preset]
    const dir = new THREE.Vector3(...presetInfo.dir).normalize()
    up = new THREE.Vector3(...presetInfo.up)
    position = target.clone().addScaledVector(dir, fitDistance)
    if (!label) label = presetInfo.label
  } else if (view.kind === "orbit") {
    if (view.target) target = new THREE.Vector3(...view.target)
    const az = THREE.MathUtils.degToRad(view.azimuthDeg)
    const el = THREE.MathUtils.degToRad(view.elevationDeg)
    const dir = new THREE.Vector3(
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    ).normalize()
    const dist = view.distance ?? fitDistance
    position = target.clone().addScaledVector(dir, dist)
    if (!label)
      label = `AZ ${Math.round(view.azimuthDeg)} EL ${Math.round(view.elevationDeg)}`
  } else {
    position = new THREE.Vector3(...view.position)
    if (view.target) target = new THREE.Vector3(...view.target)
    if (view.up) up = new THREE.Vector3(...view.up).normalize()
    if (!label) label = "CUSTOM"
  }

  const distToTarget = Math.max(position.distanceTo(target), 0.001)
  const near = Math.max(distToTarget / 500, radius / 1000, 1e-4)
  const far = Math.max(distToTarget + radius * 12, radius * 20, 100)

  let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  if (projection === "orthographic") {
    const halfHeight = ((radius * (1 + padding)) / zoom) * aspectFactor
    const halfWidth = halfHeight * aspect
    camera = new THREE.OrthographicCamera(
      -halfWidth,
      halfWidth,
      halfHeight,
      -halfHeight,
      near,
      far,
    )
  } else {
    camera = new THREE.PerspectiveCamera(fovDeg, aspect, near, far)
  }

  camera.up.copy(up)
  camera.position.copy(position)
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()

  const clipped = isBoxClipped(targetBounds, camera)
  return {
    camera,
    targetBounds,
    info: {
      label,
      projection,
      position: toVec3(position),
      target: toVec3(target),
      fovDeg: projection === "perspective" ? fovDeg : undefined,
      clipped,
    },
  }
}
