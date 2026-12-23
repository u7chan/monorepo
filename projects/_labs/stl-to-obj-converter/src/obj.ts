import type { Mesh } from "./stl"

export type Part = { name: string; mesh: Mesh }
export type Options = { zUpToYUp: boolean; scale: number }

export function transform(positions: number[], { zUpToYUp, scale }: Options): number[] {
  const result: number[] = []
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]! * scale
    const y = positions[i + 1]! * scale
    const z = positions[i + 2]! * scale
    if (zUpToYUp) result.push(x, z, -y)
    else result.push(x, y, z)
  }
  return result
}

export function toObj(parts: Part[], options: Options): string {
  const lines = ["# Converted from STL"]
  let base = 1
  for (const { name, mesh } of parts) {
    const positions = transform(mesh.positions, options)
    // OBJ の名前は空白で区切られ、2 語目以降が別の名前として扱われる
    lines.push(`o ${name.trim().replace(/\s+/g, "_") || "part"}`)
    for (let i = 0; i < positions.length; i += 3) {
      lines.push(
        `v ${format(positions[i]!)} ${format(positions[i + 1]!)} ${format(positions[i + 2]!)}`,
      )
    }
    lines.push("s off")
    const { indices } = mesh
    for (let i = 0; i < indices.length; i += 3) {
      lines.push(`f ${indices[i]! + base} ${indices[i + 1]! + base} ${indices[i + 2]! + base}`)
    }
    base += positions.length / 3
  }
  return `${lines.join("\n")}\n`
}

function format(value: number): string {
  const rounded = Number(value.toPrecision(9))
  const text = String(rounded)
  // 指数表記を読めない OBJ ローダーがある
  const plain = text.includes("e-") ? rounded.toFixed(20).replace(/\.?0+$/, "") : text
  return plain === "-0" ? "0" : plain
}
