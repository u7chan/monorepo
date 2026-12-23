export type Mesh = {
  /** x, y, z の繰り返し。同じ座標の頂点は 1 つにまとめてある */
  positions: number[]
  /** 三角形ごとに 3 つの頂点番号（0 始まり） */
  indices: number[]
  /** 面積を持たないため取り除いた三角形の数 */
  dropped: number
}

const HEADER_BYTES = 84
const TRIANGLE_BYTES = 50

export function parseStl(bytes: Uint8Array): Mesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const declared = bytes.length >= HEADER_BYTES ? view.getUint32(80, true) : 0
  const expected = HEADER_BYTES + declared * TRIANGLE_BYTES
  const exactBinary = bytes.length >= HEADER_BYTES && bytes.length === expected

  // "solid" で始まるバイナリ STL を書き出すソフトがあるため、先頭の文字だけでは判定しない
  if (!exactBinary) {
    const text = new TextDecoder().decode(bytes)
    if (/^\s*solid\b/.test(text) && /\b(facet|endsolid)\b/.test(text)) {
      return weld(readAscii(text))
    }
    if (bytes.length < HEADER_BYTES) throw new Error("STL ファイルではありません")
    if (bytes.length < expected) throw new Error("ファイルが途中で切れているか、STL ではありません")
  }
  return weld(readBinary(view, declared))
}

function readBinary(view: DataView, triangles: number): number[] {
  const coordinates: number[] = []
  for (let t = 0; t < triangles; t++) {
    const vertices = HEADER_BYTES + t * TRIANGLE_BYTES + 12
    for (let i = 0; i < 9; i++) coordinates.push(shortest(view.getFloat32(vertices + i * 4, true)))
  }
  return coordinates
}

// float32 の 0.1 は 0.10000000149… なので、そのまま倍率を掛けると端数が出力に残る
function shortest(single: number): number {
  for (let digits = 6; digits < 9; digits++) {
    const value = Number(single.toPrecision(digits))
    if (Math.fround(value) === single) return value
  }
  return Number(single.toPrecision(9))
}

function readAscii(text: string): number[] {
  const coordinates: number[] = []
  for (const [, x, y, z] of text.matchAll(/^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/gm)) {
    coordinates.push(Number(x), Number(y), Number(z))
  }
  const facets = text.match(/^\s*facet\b/gm)?.length ?? 0
  if (coordinates.length !== facets * 9) {
    throw new Error("三角形の頂点が足りないか、多すぎます")
  }
  return coordinates
}

function weld(coordinates: number[]): Mesh {
  if (coordinates.length === 0) throw new Error("三角形が入っていません")

  const positions: number[] = []
  const indices: number[] = []
  const known = new Map<string, number>()
  let dropped = 0

  const indexAt = (offset: number) => {
    const x = coordinates[offset]!
    const y = coordinates[offset + 1]!
    const z = coordinates[offset + 2]!
    if (!Number.isFinite(x + y + z)) throw new Error("座標に数値ではない値が入っています")
    const key = `${x},${y},${z}`
    let index = known.get(key)
    if (index === undefined) {
      index = positions.length / 3
      known.set(key, index)
      positions.push(x, y, z)
    }
    return index
  }

  for (let offset = 0; offset < coordinates.length; offset += 9) {
    const a = indexAt(offset)
    const b = indexAt(offset + 3)
    const c = indexAt(offset + 6)
    if (a === b || b === c || c === a) dropped++
    else indices.push(a, b, c)
  }
  if (indices.length === 0) throw new Error("面積のある三角形が入っていません")
  return { positions, indices, dropped }
}
