import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  GridHelper,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three"
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js"
import { transform, type Options, type Part } from "./obj"

export function createPreview(container: HTMLElement) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  container.append(renderer.domElement)

  const scene = new Scene()
  const camera = new PerspectiveCamera(35, 1, 0.1, 1000)
  const controls = new OrbitControls(camera, renderer.domElement)
  const sun = new DirectionalLight(0xffffff, 2.4)
  sun.position.set(2, 3, 4)
  scene.add(new HemisphereLight(0xffffff, 0x8a8f98, 1.8), sun)

  const solid = new MeshStandardMaterial({ color: 0xd9a066, roughness: 0.8, flatShading: true })
  const wire = new MeshBasicMaterial({ color: 0x2b4a5e, wireframe: true })
  let material: MeshStandardMaterial | MeshBasicMaterial = solid
  let model = new Group()
  let grid: GridHelper | undefined

  const render = () => renderer.render(scene, camera)
  controls.addEventListener("change", render)

  new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container
    if (width === 0 || height === 0) return
    renderer.setSize(width, height)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    render()
  }).observe(container)

  return {
    setWireframe(enabled: boolean) {
      material = enabled ? wire : solid
      for (const child of model.children) (child as Mesh).material = material
      render()
    },
    show(parts: Part[], options: Options) {
      for (const child of model.children) (child as Mesh).geometry.dispose()
      scene.remove(model)
      if (grid) {
        scene.remove(grid)
        grid.dispose()
        grid = undefined
      }
      model = new Group()
      scene.add(model)

      for (const { mesh } of parts) {
        const geometry = new BufferGeometry()
        const positions = Float32Array.from(transform(mesh.positions, options))
        geometry.setAttribute("position", new BufferAttribute(positions, 3))
        geometry.setIndex(mesh.indices)
        model.add(new Mesh(geometry, material))
      }

      if (parts.length > 0) {
        const box = new Box3().setFromObject(model)
        const { center, radius } = box.getBoundingSphere(new Sphere())
        grid = new GridHelper(radius * 3, 12, 0x9aa0a8, 0xc9cdd2)
        grid.position.set(center.x, box.min.y, center.z)
        scene.add(grid)

        camera.near = radius / 100
        camera.far = radius * 100
        camera.updateProjectionMatrix()
        camera.position.copy(center).add(new Vector3(0.7, 0.45, 1).setLength(radius * 4))
        controls.target.copy(center)
        controls.update()
      }
      render()
    },
  }
}
