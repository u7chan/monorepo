import * as THREE from "three"
import type { BackgroundMode, CameraProjection } from "../../shared/types"

export function chooseGridStep(extent: number): number {
  const safeExtent = Math.max(extent, 1e-4)
  const raw = safeExtent / 8
  const power = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / power
  if (normalized <= 1.5) return power
  if (normalized <= 3.5) return 2 * power
  if (normalized <= 7.5) return 5 * power
  return 10 * power
}

export function formatGridStep(step: number, unitLabel?: string): string {
  const formatted =
    step >= 1
      ? Number(step.toFixed(2)).toString()
      : Number(step.toPrecision(2)).toString()
  return `${formatted}${unitLabel ?? "u"}`
}

export function createGroundGrid(
  bounds: THREE.Box3,
  background: BackgroundMode,
): { helper: THREE.GridHelper; step: number } {
  const size = new THREE.Vector3()
  bounds.getSize(size)
  const center = new THREE.Vector3()
  bounds.getCenter(center)

  const maxHorizontal = Math.max(
    size.x,
    size.z,
    Math.abs(center.x) * 2 + size.x,
    Math.abs(center.z) * 2 + size.z,
    0.5,
  )
  const step = chooseGridStep(maxHorizontal)
  const divisions = Math.min(
    40,
    Math.max(10, Math.ceil((maxHorizontal * 2.2) / step) * 2),
  )
  const gridSize = divisions * step

  const centerLineColor = background === "dark" ? 0x64748b : 0x64748b
  const gridColor = background === "dark" ? 0x334155 : 0xb8c2cc
  const helper = new THREE.GridHelper(
    gridSize,
    divisions,
    centerLineColor,
    gridColor,
  )
  helper.position.set(0, 0, 0)
  return { helper, step }
}

export function drawPanelHud(params: {
  ctx: CanvasRenderingContext2D
  x: number
  y: number
  width: number
  height: number
  camera: THREE.Camera
  label?: string
  projection?: CameraProjection
  gridStepText?: string
  showAxes: boolean
  showLabel: boolean
  background: BackgroundMode
}) {
  const {
    ctx,
    x,
    y,
    width,
    height,
    camera,
    label,
    projection,
    gridStepText,
    showAxes,
    showLabel,
    background,
  } = params

  const isDark = background === "dark"
  const badgeBg = isDark
    ? "rgba(15, 23, 42, 0.78)"
    : "rgba(255, 255, 255, 0.84)"
  const badgeFg = isDark ? "#f1f5f9" : "#0f172a"
  const borderCol = isDark
    ? "rgba(148, 163, 184, 0.35)"
    : "rgba(100, 116, 139, 0.35)"

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, width, height)
  ctx.clip()

  const fontSize = Math.max(11, Math.min(14, Math.round(width / 34)))
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`
  ctx.textBaseline = "middle"

  if (showLabel && label) {
    const projSuffix =
      projection === "orthographic"
        ? " [ortho]"
        : projection === "perspective"
          ? " [persp]"
          : ""
    const text = `${label}${projSuffix}`
    const padX = 8
    const boxH = fontSize + 10
    const textW = ctx.measureText(text).width
    const bx = x + 8
    const by = y + 8

    ctx.fillStyle = badgeBg
    ctx.strokeStyle = borderCol
    ctx.lineWidth = 1
    ctx.fillRect(bx, by, textW + padX * 2, boxH)
    ctx.strokeRect(bx, by, textW + padX * 2, boxH)

    ctx.fillStyle = badgeFg
    ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5)
  }

  if (gridStepText) {
    const text = `grid: ${gridStepText}`
    const padX = 7
    const boxH = fontSize + 8
    const textW = ctx.measureText(text).width
    const bx = x + 8
    const by = y + height - boxH - 8

    ctx.fillStyle = badgeBg
    ctx.strokeStyle = borderCol
    ctx.lineWidth = 1
    ctx.fillRect(bx, by, textW + padX * 2, boxH)
    ctx.strokeRect(bx, by, textW + padX * 2, boxH)

    ctx.fillStyle = badgeFg
    ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5)
  }

  if (showAxes) {
    const gizmoRadius = Math.max(
      18,
      Math.min(28, Math.round(Math.min(width, height) * 0.065)),
    )
    const cx = x + width - gizmoRadius - 18
    const cy = y + height - gizmoRadius - 18

    ctx.beginPath()
    ctx.arc(cx, cy, gizmoRadius + 10, 0, Math.PI * 2)
    ctx.fillStyle = badgeBg
    ctx.fill()
    ctx.strokeStyle = borderCol
    ctx.lineWidth = 1
    ctx.stroke()

    const invQuat = camera.quaternion.clone().invert()
    const axes = [
      {
        vec: new THREE.Vector3(1, 0, 0).applyQuaternion(invQuat),
        color: "#ef4444",
        label: "X",
      },
      {
        vec: new THREE.Vector3(0, 1, 0).applyQuaternion(invQuat),
        color: "#22c55e",
        label: "Y",
      },
      {
        vec: new THREE.Vector3(0, 0, 1).applyQuaternion(invQuat),
        color: "#3b82f6",
        label: "Z",
      },
    ]
    // 奥側の軸から先に描いて手前を上書きする
    axes.sort((a, b) => a.vec.z - b.vec.z)

    ctx.font = `700 ${Math.max(10, Math.round(gizmoRadius * 0.48))}px ui-monospace, monospace`
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"

    for (const axis of axes) {
      const ex = cx + axis.vec.x * gizmoRadius
      const ey = cy - axis.vec.y * gizmoRadius
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.lineTo(ex, ey)
      ctx.strokeStyle = axis.color
      ctx.lineWidth = 2.2
      ctx.stroke()

      const lx = cx + axis.vec.x * (gizmoRadius + 6)
      const ly = cy - axis.vec.y * (gizmoRadius + 6)
      ctx.fillStyle = axis.color
      ctx.fillText(axis.label, lx, ly)
    }
    ctx.textAlign = "left"
  }

  ctx.restore()
}
