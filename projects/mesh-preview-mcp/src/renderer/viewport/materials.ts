import * as THREE from "three"
import type { RenderMode } from "../../shared/types"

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

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj)
  })
  return meshes
}

export function applyRenderMode(
  root: THREE.Object3D,
  mode: RenderMode,
  highlightNodes: string[] = [],
) {
  const highlightSet = new Set(highlightNodes)
  const meshes = collectMeshes(root)

  for (const mesh of meshes) {
    const highlighted =
      highlightSet.size > 0 && isHighlighted(mesh, highlightSet)

    switch (mode) {
      case "pbr": {
        if (highlighted) {
          const edgeGeom = new THREE.EdgesGeometry(mesh.geometry, 15)
          const edgeLines = new THREE.LineSegments(
            edgeGeom,
            new THREE.LineBasicMaterial({ color: 0xf59e0b }),
          )
          mesh.add(edgeLines)
        }
        break
      }
      case "clay": {
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xf59e0b : 0xd6dce5,
          roughness: 0.78,
          metalness: 0.04,
        })
        break
      }
      case "wireframe": {
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xfde68a : 0xe2e8f0,
          roughness: 0.85,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        })
        const wireGeom = new THREE.WireframeGeometry(mesh.geometry)
        const wire = new THREE.LineSegments(
          wireGeom,
          new THREE.LineBasicMaterial({
            color: highlighted ? 0xb45309 : 0x1e293b,
          }),
        )
        mesh.add(wire)
        break
      }
      case "backface": {
        // 表面は落ち着いたグレー、裏面だけを鮮明な赤で重ね描きして法線反転を一目で見抜く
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
        mesh.add(backOverlay)
        break
      }
      case "normals": {
        mesh.material = new THREE.MeshNormalMaterial({
          side: THREE.DoubleSide,
        })
        break
      }
      case "xray": {
        mesh.material = new THREE.MeshStandardMaterial({
          color: highlighted ? 0xf59e0b : 0x60a5fa,
          opacity: highlighted ? 0.45 : 0.25,
          transparent: true,
          depthWrite: false,
          roughness: 0.4,
          metalness: 0.1,
          side: THREE.DoubleSide,
        })
        const edgeGeom = new THREE.EdgesGeometry(mesh.geometry, 20)
        const edges = new THREE.LineSegments(
          edgeGeom,
          new THREE.LineBasicMaterial({
            color: highlighted ? 0xd97706 : 0x1d4ed8,
            opacity: 0.75,
            transparent: true,
          }),
        )
        mesh.add(edges)
        break
      }
    }
  }
}

export function applyGhostDiffMaterial(root: THREE.Object3D) {
  const meshes = collectMeshes(root)
  for (const mesh of meshes) {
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
    mesh.add(edges)
  }
}
