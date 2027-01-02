import * as THREE from "three"

export function computeWorldBounds(
  ...objects: (THREE.Object3D | undefined)[]
): THREE.Box3 {
  const box = new THREE.Box3()
  for (const object of objects) {
    // precise を省くとローカル BBox の 8 隅を変換した箱になり、回転した形状で実寸より大きくなる
    if (object) box.expandByObject(object, true)
  }
  return box
}
