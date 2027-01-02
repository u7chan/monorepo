import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import type {
  BackgroundMode,
  ImageFormat,
  InspectResult,
  ResolvedCameraInfo,
  Vec3,
  ViewportInspectJob,
  ViewportRenderJob,
  ViewportRenderOutput,
} from "../../shared/types"
import { createCameraForView } from "./camera"
import { createGroundGrid, drawPanelHud, formatGridStep } from "./hud"
import { buildSceneSummary, runGeometryInspection } from "./inspect"
import { buildSceneGraph, disposeObject3D } from "./loaders"
import { applyGhostDiffMaterial, applyRenderMode } from "./materials"

declare global {
  interface Window {
    __MESH_PREVIEW__?: {
      ping: () => { ok: true }
      render: (job: ViewportRenderJob) => Promise<ViewportRenderOutput>
      inspect: (job: ViewportInspectJob) => Promise<InspectResult>
    }
  }
}

const BACKGROUND_HEX: Record<BackgroundMode, number> = {
  neutral: 0xe8edf3,
  light: 0xf8fafc,
  dark: 0x161b22,
}

const MIME_MAP: Record<ImageFormat, string> = {
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png",
}

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
  powerPreference: "high-performance",
})
renderer.setPixelRatio(1)
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.05

const pmremGenerator = new THREE.PMREMGenerator(renderer)
const roomEnvTexture = pmremGenerator.fromScene(
  new RoomEnvironment(),
  0.04,
).texture
pmremGenerator.dispose()

function createStudioScene(background: BackgroundMode): THREE.Scene {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(BACKGROUND_HEX[background])
  scene.environment = roomEnvTexture

  const hemi = new THREE.HemisphereLight(0xffffff, 0x778899, 0.7)
  scene.add(hemi)

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.35)
  keyLight.position.set(5, 8, 6)
  scene.add(keyLight)

  const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.55)
  fillLight.position.set(-6, 4, -4)
  scene.add(fillLight)

  return scene
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: ImageFormat,
  quality: number,
): { dataBase64: string; mimeType: string } {
  const mimeType = MIME_MAP[format]
  const dataUrl =
    format === "png"
      ? canvas.toDataURL(mimeType)
      : canvas.toDataURL(mimeType, Math.max(0.01, Math.min(1, quality / 100)))
  const commaIdx = dataUrl.indexOf(",")
  return {
    dataBase64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
    mimeType,
  }
}

function computeGridDimensions(count: number): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 }
  if (count === 2) return { cols: 2, rows: 1 }
  if (count <= 4) return { cols: 2, rows: 2 }
  if (count <= 6) return { cols: 3, rows: 2 }
  return { cols: 3, rows: 3 }
}

function computePixelDiffRatio(
  bufA: Uint8ClampedArray,
  bufB: Uint8ClampedArray,
): number {
  const pixelCount = Math.floor(Math.min(bufA.length, bufB.length) / 4)
  if (pixelCount === 0) return 0
  let changed = 0
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const dr = Math.abs((bufA[i] ?? 0) - (bufB[i] ?? 0))
    const dg = Math.abs((bufA[i + 1] ?? 0) - (bufB[i + 1] ?? 0))
    const db = Math.abs((bufA[i + 2] ?? 0) - (bufB[i + 2] ?? 0))
    if (dr + dg + db > 18) changed++
  }
  return Math.round((changed / pixelCount) * 10_000) / 10_000
}

function renderToCanvas2D(
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
): HTMLCanvasElement {
  renderer.setSize(width, height, false)
  renderer.render(scene, camera)

  const copy = document.createElement("canvas")
  copy.width = width
  copy.height = height
  const ctx = copy.getContext("2d")!
  ctx.drawImage(renderer.domElement, 0, 0)
  return copy
}

function readRgbaPixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const ctx = canvas.getContext("2d")!
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

async function handleRender(
  job: ViewportRenderJob,
): Promise<ViewportRenderOutput> {
  const studioScene = createStudioScene(job.background)
  const extras: THREE.Object3D[] = []
  let mainRoot: THREE.Group | undefined
  let compareRoot: THREE.Group | undefined

  try {
    const builtMain = await buildSceneGraph(job.scene, job.maxTriangles)
    mainRoot = builtMain.root
    const mainSummary = buildSceneSummary(mainRoot, builtMain.appliedUpAxis)

    let compareSummary: ReturnType<typeof buildSceneSummary> | undefined
    if (job.compareScene) {
      const builtCompare = await buildSceneGraph(
        job.compareScene,
        job.maxTriangles,
      )
      compareRoot = builtCompare.root
      compareSummary = buildSceneSummary(
        compareRoot,
        builtCompare.appliedUpAxis,
      )
    }

    applyRenderMode(mainRoot, job.renderMode, job.overlays.highlightNodes)
    if (compareRoot) {
      // ghost_overlay でも pixel diff 計測時は同一シェーディングで比較するため先に renderMode を揃える
      applyRenderMode(compareRoot, job.renderMode, job.overlays.highlightNodes)
    }

    const unionBounds = new THREE.Box3().setFromObject(mainRoot)
    if (compareRoot) unionBounds.expandByObject(compareRoot)

    let gridStepText: string | undefined
    if (job.overlays.grid) {
      const { helper, step } = createGroundGrid(unionBounds, job.background)
      studioScene.add(helper)
      extras.push(helper)
      gridStepText = formatGridStep(step, job.scene.unitLabel)
    }

    if (job.overlays.bbox && !unionBounds.isEmpty()) {
      const bboxHelper = new THREE.Box3Helper(unionBounds, 0xf59e0b)
      studioScene.add(bboxHelper)
      extras.push(bboxHelper)
    }

    const isSideBySide = Boolean(compareRoot && job.diffMode === "side_by_side")
    const isGhostDiff = Boolean(compareRoot && job.diffMode === "ghost_overlay")

    const viewCount = job.views.length
    const isSheet = job.layout === "sheet" && viewCount > 1
    const { cols, rows } = isSheet
      ? computeGridDimensions(viewCount)
      : { cols: 1, rows: 1 }

    let tileW = job.image.width
    let tileH = job.image.height
    if (isSideBySide) {
      tileW = Math.max(256, Math.round(tileW * 1.5))
    }
    if (isSheet) {
      const totalW = tileW * cols
      const totalH = tileH * rows
      const maxTotal = Math.max(totalW, totalH)
      if (maxTotal > job.image.maxDimension) {
        const scale = job.image.maxDimension / maxTotal
        tileW = Math.max(160, Math.floor(tileW * scale))
        tileH = Math.max(160, Math.floor(tileH * scale))
      }
    }

    const renderedPanels: Array<{
      canvas: HTMLCanvasElement
      label: string
    }> = []
    const cameras: ResolvedCameraInfo[] = []
    const diffRatios: number[] = []

    if (isGhostDiff && compareRoot) {
      const preparedViews = job.views.map((view) =>
        createCameraForView({
          view,
          aspect: tileW / tileH,
          sceneRoot: mainRoot!,
          compareRoot,
        }),
      )

      for (const { camera } of preparedViews) {
        studioScene.add(compareRoot)
        const beforeOnly = renderToCanvas2D(studioScene, camera, tileW, tileH)
        studioScene.remove(compareRoot)

        studioScene.add(mainRoot)
        const afterOnly = renderToCanvas2D(studioScene, camera, tileW, tileH)
        studioScene.remove(mainRoot)

        diffRatios.push(
          computePixelDiffRatio(
            readRgbaPixels(beforeOnly),
            readRgbaPixels(afterOnly),
          ),
        )
      }

      applyGhostDiffMaterial(compareRoot)
      studioScene.add(mainRoot)
      studioScene.add(compareRoot)

      for (const { camera, info } of preparedViews) {
        cameras.push(info)
        const combined = renderToCanvas2D(studioScene, camera, tileW, tileH)
        const ctx = combined.getContext("2d")!
        drawPanelHud({
          ctx,
          x: 0,
          y: 0,
          width: tileW,
          height: tileH,
          camera,
          label: `DIFF · ${info.label}`,
          projection: info.projection,
          gridStepText,
          showAxes: job.overlays.axes,
          showLabel: job.overlays.labels,
          background: job.background,
        })
        renderedPanels.push({ canvas: combined, label: info.label })
      }

      studioScene.remove(compareRoot)
      studioScene.remove(mainRoot)
    } else {
      for (const view of job.views) {
        if (isSideBySide && compareRoot) {
          const halfW = Math.floor(tileW / 2)
          const aspect = halfW / tileH
          const { camera, info } = createCameraForView({
            view,
            aspect,
            sceneRoot: mainRoot,
            compareRoot,
          })
          cameras.push(info)

          studioScene.add(compareRoot)
          const beforeCanvas = renderToCanvas2D(
            studioScene,
            camera,
            halfW,
            tileH,
          )
          studioScene.remove(compareRoot)

          studioScene.add(mainRoot)
          const afterCanvas = renderToCanvas2D(
            studioScene,
            camera,
            halfW,
            tileH,
          )
          studioScene.remove(mainRoot)

          diffRatios.push(
            computePixelDiffRatio(
              readRgbaPixels(beforeCanvas),
              readRgbaPixels(afterCanvas),
            ),
          )

          const pairCanvas = document.createElement("canvas")
          pairCanvas.width = halfW * 2
          pairCanvas.height = tileH
          const ctx = pairCanvas.getContext("2d")!
          ctx.drawImage(beforeCanvas, 0, 0)
          ctx.drawImage(afterCanvas, halfW, 0)

          ctx.strokeStyle = job.background === "dark" ? "#475569" : "#94a3b8"
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.moveTo(halfW, 0)
          ctx.lineTo(halfW, tileH)
          ctx.stroke()

          drawPanelHud({
            ctx,
            x: 0,
            y: 0,
            width: halfW,
            height: tileH,
            camera,
            label: `BEFORE · ${info.label}`,
            projection: info.projection,
            gridStepText,
            showAxes: job.overlays.axes,
            showLabel: job.overlays.labels,
            background: job.background,
          })
          drawPanelHud({
            ctx,
            x: halfW,
            y: 0,
            width: halfW,
            height: tileH,
            camera,
            label: `AFTER · ${info.label}`,
            projection: info.projection,
            gridStepText,
            showAxes: job.overlays.axes,
            showLabel: job.overlays.labels,
            background: job.background,
          })

          renderedPanels.push({ canvas: pairCanvas, label: info.label })
        } else {
          const aspect = tileW / tileH
          const { camera, info } = createCameraForView({
            view,
            aspect,
            sceneRoot: mainRoot,
            compareRoot,
          })
          cameras.push(info)

          studioScene.add(mainRoot)
          const panel = renderToCanvas2D(studioScene, camera, tileW, tileH)
          studioScene.remove(mainRoot)

          const ctx = panel.getContext("2d")!
          drawPanelHud({
            ctx,
            x: 0,
            y: 0,
            width: tileW,
            height: tileH,
            camera,
            label: info.label,
            projection: info.projection,
            gridStepText,
            showAxes: job.overlays.axes,
            showLabel: job.overlays.labels,
            background: job.background,
          })
          renderedPanels.push({ canvas: panel, label: info.label })
        }
      }
    }

    const images: ViewportRenderOutput["images"] = []
    if (isSheet) {
      const cellW = renderedPanels[0]?.canvas.width ?? tileW
      const cellH = renderedPanels[0]?.canvas.height ?? tileH
      const sheetCanvas = document.createElement("canvas")
      sheetCanvas.width = cellW * cols
      sheetCanvas.height = cellH * rows
      const ctx = sheetCanvas.getContext("2d")!
      ctx.fillStyle = `#${BACKGROUND_HEX[job.background].toString(16).padStart(6, "0")}`
      ctx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height)

      renderedPanels.forEach((panel, idx) => {
        const col = idx % cols
        const row = Math.floor(idx / cols)
        ctx.drawImage(panel.canvas, col * cellW, row * cellH)
      })

      ctx.strokeStyle = job.background === "dark" ? "#334155" : "#cbd5e1"
      ctx.lineWidth = 2
      for (let c = 1; c < cols; c++) {
        ctx.beginPath()
        ctx.moveTo(c * cellW, 0)
        ctx.lineTo(c * cellW, sheetCanvas.height)
        ctx.stroke()
      }
      for (let r = 1; r < rows; r++) {
        ctx.beginPath()
        ctx.moveTo(0, r * cellH)
        ctx.lineTo(sheetCanvas.width, r * cellH)
        ctx.stroke()
      }

      const encoded = encodeCanvas(
        sheetCanvas,
        job.image.format,
        job.image.quality,
      )
      images.push({
        ...encoded,
        width: sheetCanvas.width,
        height: sheetCanvas.height,
        label: "sheet",
      })
    } else {
      for (const panel of renderedPanels) {
        const encoded = encodeCanvas(
          panel.canvas,
          job.image.format,
          job.image.quality,
        )
        images.push({
          ...encoded,
          width: panel.canvas.width,
          height: panel.canvas.height,
          label: panel.label,
        })
      }
    }

    let diffMeta: ViewportRenderOutput["diff"]
    if (compareSummary && job.diffMode) {
      const avgRatio =
        diffRatios.length > 0
          ? round4(diffRatios.reduce((a, b) => a + b, 0) / diffRatios.length)
          : 0
      const sizeDelta: Vec3 = [
        round4(mainSummary.bounds.size[0] - compareSummary.bounds.size[0]),
        round4(mainSummary.bounds.size[1] - compareSummary.bounds.size[1]),
        round4(mainSummary.bounds.size[2] - compareSummary.bounds.size[2]),
      ]
      diffMeta = {
        mode: job.diffMode,
        changedPixelRatio: avgRatio,
        bboxSizeDelta: sizeDelta,
        vertexCountDelta:
          mainSummary.stats.vertexCount - compareSummary.stats.vertexCount,
        triangleCountDelta:
          mainSummary.stats.triangleCount - compareSummary.stats.triangleCount,
      }
    }

    return {
      images,
      cameras,
      summary: mainSummary,
      diff: diffMeta,
    }
  } finally {
    if (mainRoot) disposeObject3D(mainRoot)
    if (compareRoot) disposeObject3D(compareRoot)
    for (const extra of extras) {
      studioScene.remove(extra)
      disposeObject3D(extra)
    }
  }
}

async function handleInspect(job: ViewportInspectJob): Promise<InspectResult> {
  const { root, appliedUpAxis } = await buildSceneGraph(
    job.scene,
    job.maxTriangles,
  )
  try {
    return runGeometryInspection({
      root,
      appliedUpAxis,
      nodeName: job.nodeName,
      checks: job.checks,
    })
  } finally {
    disposeObject3D(root)
  }
}

window.__MESH_PREVIEW__ = {
  ping: () => ({ ok: true }),
  render: handleRender,
  inspect: handleInspect,
}
