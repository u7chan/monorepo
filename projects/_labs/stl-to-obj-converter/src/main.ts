import "./style.css"
import { loadFiles, toObjZip } from "./files"
import { toObj, transform, type Options, type Part } from "./obj"
import { createPreview } from "./preview"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

const input = $<HTMLInputElement>("files")
const yUp = $<HTMLInputElement>("y-up")
const wireframe = $<HTMLInputElement>("wireframe")
const scale = $<HTMLSelectElement>("scale")
const saveOne = $<HTMLButtonElement>("save-one")
const saveZip = $<HTMLButtonElement>("save-zip")

let parts: Part[] = []
let outputName = "model"
let preview: ReturnType<typeof createPreview> | undefined
try {
  preview = createPreview($("preview"))
  preview.setWireframe(wireframe.checked)
} catch {
  $("hint").textContent = "WebGL を使えないため、プレビューを表示できません（変換はできます）"
}

const options = (): Options => ({ zUpToYUp: yUp.checked, scale: Number(scale.value) })

let latest = 0
async function open(files: File[]) {
  if (files.length === 0) return
  const turn = ++latest
  const inputs = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  )
  if (turn !== latest) return

  const loaded = loadFiles(inputs)
  parts = loaded.parts
  outputName = files.length === 1 ? files[0]!.name.replace(/\.(stl|zip)$/i, "") : "model"
  showErrors(loaded.errors)
  refresh()
}

function showErrors(errors: string[]) {
  $("errors").replaceChildren(...errors.map((error) => element("li", error)))
  $("errors").hidden = errors.length === 0
}

function refresh() {
  const triangles = parts.map(({ mesh }) => mesh.indices.length / 3)
  const vertices = parts.map(({ mesh }) => mesh.positions.length / 3)
  $("total-triangles").textContent = sum(triangles).toLocaleString()
  $("total-vertices").textContent = sum(vertices).toLocaleString()
  $("parts").replaceChildren(
    ...parts.map(({ name, mesh }, i) => {
      const row = document.createElement("tr")
      const note = mesh.dropped > 0 ? `（つぶれた面を ${mesh.dropped} 枚除去）` : ""
      row.append(
        element("td", name + note),
        element("td", triangles[i]!.toLocaleString()),
        element("td", vertices[i]!.toLocaleString()),
      )
      return row
    }),
  )
  $("result").hidden = parts.length === 0
  if (preview) $("hint").hidden = parts.length > 0
  $("view-options").hidden = !preview || parts.length === 0
  $("size").textContent = parts.length > 0 ? describeSize() : ""
  saveOne.disabled = parts.length === 0
  saveZip.disabled = parts.length === 0
  saveZip.hidden = parts.length < 2
  saveOne.textContent = parts.length < 2 ? "OBJ を保存" : "1 つの OBJ で保存"
  preview?.show(parts, options())
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

function describeSize(): string {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const { mesh } of parts) {
    transform(mesh.positions, options()).forEach((value, i) => {
      min[i % 3] = Math.min(min[i % 3]!, value)
      max[i % 3] = Math.max(max[i % 3]!, value)
    })
  }
  const [x, y, z] = max.map((value, i) => Number((value - min[i]!).toPrecision(5)))
  return `X ${x} × Y ${y} × Z ${z}`
}

function element(tag: string, text: string) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function save(content: BlobPart, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

input.addEventListener("change", () => {
  void open([...(input.files ?? [])])
  // 同じファイルを選び直しても change が起きるようにする
  input.value = ""
})
yUp.addEventListener("change", refresh)
scale.addEventListener("change", refresh)
wireframe.addEventListener("change", () => preview?.setWireframe(wireframe.checked))
saveOne.addEventListener("click", () =>
  save(toObj(parts, options()), "model/obj", `${outputName}.obj`),
)
saveZip.addEventListener("click", () =>
  save(toObjZip(parts, options()), "application/zip", `${outputName}-obj.zip`),
)

document.addEventListener("dragover", (event) => {
  event.preventDefault()
  document.body.classList.add("dragging")
})
document.addEventListener("dragleave", (event) => {
  if (event.relatedTarget === null) document.body.classList.remove("dragging")
})
document.addEventListener("drop", (event) => {
  event.preventDefault()
  document.body.classList.remove("dragging")
  void open([...(event.dataTransfer?.files ?? [])])
})
