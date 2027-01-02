import * as THREE from "three"
import type { RenderMode } from "../../shared/types"
import { disposeObject3D, disposeUnusedMaterials } from "./loaders"

function isHighlighted(
  obj: THREE.Object3D,
  highlightSet: Set<string>,
): boolean {
  let current: THREE.Object3D | null = obj
  while (current) {
    if (current.name && highlightSet.has(current.name)) return true
    current = current.parent
  }
  return false
}

function collectBaseMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !obj.userData.__renderModeOverlay) {
      meshes.push(obj)
    }
  })
  return meshes
}

function clearRenderModeOverlays(root: THREE.Object3D) {
  const overlays: THREE.Object3D[] = []
  root.traverse((obj) => {
    if (obj.userData.__renderModeOverlay) {
      overlays.push(obj)
    }
  })
  for (const overlay of overlays) {
    overlay.parent?.remove(overlay)
    // 親メッシュの BufferGeometry を共有する backface オーバーレイはジオメトリを破棄しない
    if (overlay.userData.__sharedGeometry) {
      const mats =
        overlay instanceof THREE.Mesh || overlay instanceof THREE.LineSegments
          ? Array.isArray(overlay.material)
            ? overlay.material
            : [overlay.material]
          : []
      for (const mat of mats) mat.dispose()
    } else {
      disposeObject3D(overlay)
    }
  }
}

function recordPreviousMaterials(
  mesh: THREE.Mesh,
  bucket: Set<THREE.Material>,
) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  for (const mat of mats) bucket.add(mat)
}

export function applyRenderMode(
  root: THREE.Object3D,
  mode: RenderMode,
  highlightNodes: string[] = [],
) {
  clearRenderModeOverlays(root)
  const highlightSet = new Set(highlightNodes)
  const meshes = collectBaseMeshes(root)
  const previousMaterials = new Set<THREE.Material>()

  for (const mesh of meshes) {
    const highlighted =
      highlightSet.size > 0 && isHighlighted(mesh, highlightSet)

    switch (mode) {
      case "pbr": {
        if (highlighted) {
          const edgeLines = new THREE.LineSegments(
            new THREE.EdgesGeometry(mesh.geometry, 15),
            new THREE.LineBasicMaterial({ color: 0xf59e0b }),
          )
          edgeLines.userData.__renderModeOverlay = true
          mesh.add(edgeLines)
        }
        break
      }
      case "clay": {
        recordPreviousMaterials(mesh, previousMaterials)
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xf59e0b : 0xd6dce5,
          roughness: 0.78,
          metalness: 0.04,
        })
        break
      }
      case "wireframe": {
        recordPreviousMaterials(mesh, previousMaterials)
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xfde68a : 0xe2e8f0,
          roughness: 0.85,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        })
        const wire = new THREE.LineSegments(
          new THREE.WireframeGeometry(mesh.geometry),
          new THREE.LineBasicMaterial({
            color: highlighted ? 0xb45309 : 0x1e293b,
          }),
        )
        wire.userData.__renderModeOverlay = true
        mesh.add(wire)
        break
      }
      case "backface": {
        recordPreviousMaterials(mesh, previousMaterials)
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xf59e0b : 0xcbd5e1,
          roughness: 0.75,
          metalness: 0.05,
          side: THREE.FrontSide,
        })
        const backOverlay = new THREE.Mesh(
          mesh.geometry,
          new THREE.MeshBasicMaterial({
            color: 0xef233c,
            side: THREE.BackSide,
          }),
        )
        backOverlay.name = "__backface_overlay__"
        backOverlay.userData.__renderModeOverlay = true
        backOverlay.userData.__sharedGeometry = true
        mesh.add(backOverlay)
        break
      }
      case "normals": {
        recordPreviousMaterials(mesh, previousMaterials)
        mesh.material = new THREE.MeshNormalMaterial({
          side: THREE.DoubleSide,
        })
        break
      }
      case "xray": {
        recordPreviousMaterials(mesh, previousMaterials)
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xf59e0b : 0x60a5fa,
          opacity: highlighted ? 0.45 : 0.25,
          transparent: true,
          depthWrite: false,
          roughness: 0.4,
          metalness: 0.1,
          side: THREE.DoubleSide,
        })
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry, 20),
          new THREE.LineBasicMaterial({
            color: highlighted ? 0xd97706 : 0x1d4ed8,
            opacity: 0.75,
            transparent: true,
          }),
        )
        edges.userData.__renderModeOverlay = true
        mesh.add(edges)
        break
      }
    }
  }

  disposeUnusedMaterials(root, previousMaterials)
}

export function applyGhostDiffMaterial(root: THREE.Object3D) {
  clearRenderModeOverlays(root)
  const meshes = collectBaseMeshes(root)
  const previousMaterials = new Set<THREE.Material>()

  for (const mesh of meshes) {
    recordPreviousMaterials(mesh, previousMaterials)
    mesh.material = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      opacity: 0.16,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    })
    mesh.renderOrder = 998
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry, 20),
      new THREE.LineBasicMaterial({
        color: 0xe11d48,
        opacity: 0.85,
        transparent: true,
        depthTest: false,
      }),
    )
    edges.renderOrder = 999
    edges.userData.__renderModeOverlay = true
    mesh.add(edges)
  }

  disposeUnusedMaterials(root, previousMaterials)
}
