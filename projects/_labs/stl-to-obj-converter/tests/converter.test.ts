import { describe, expect, test } from "bun:test"
import { strToU8, unzipSync, zipSync } from "fflate"
import { loadFiles, toObjZip } from "../src/files"
import { toObj } from "../src/obj"
import { parseStl } from "../src/stl"

type Triangle = [number, number, number, number, number, number, number, number, number]

const asIs = { zUpToYUp: false, scale: 1 }
const square: Triangle[] = [
  [0, 0, 0, 1, 0, 0, 1, 2, 3],
  [0, 0, 0, 1, 2, 3, 0, 2, 3],
]

function binary(triangles: Triangle[], header = "test"): Uint8Array {
  const bytes = new Uint8Array(84 + triangles.length * 50)
  bytes.set(strToU8(header))
  const view = new DataView(bytes.buffer)
  view.setUint32(80, triangles.length, true)
  triangles.forEach((triangle, t) =>
    triangle.forEach((value, i) => view.setFloat32(84 + t * 50 + 12 + i * 4, value, true)),
  )
  return bytes
}

function ascii(triangles: Triangle[]): Uint8Array {
  const facets = triangles.map(
    (t) => `  facet normal 0 0 0
    outer loop
      vertex ${t.slice(0, 3).join(" ")}
      vertex ${t.slice(3, 6).join(" ")}
      vertex ${t.slice(6, 9).join(" ")}
    endloop
  endfacet`,
  )
  return strToU8(`solid test\n${facets.join("\n")}\nendsolid test\n`)
}

describe("STL の読み込み", () => {
  const expected = { positions: [0, 0, 0, 1, 0, 0, 1, 2, 3, 0, 2, 3], indices: [0, 1, 2, 0, 2, 3] }

  test("バイナリを読み、同じ座標の頂点をまとめる", () => {
    expect(parseStl(binary(square))).toEqual({ ...expected, dropped: 0 })
  })

  test("ASCII もバイナリと同じ結果になる", () => {
    expect(parseStl(ascii(square))).toEqual({ ...expected, dropped: 0 })
  })

  test("solid で始まるバイナリをバイナリとして読む", () => {
    expect(parseStl(binary(square, "solid facet"))).toEqual({ ...expected, dropped: 0 })
  })

  test("つぶれた三角形を除いて数える", () => {
    const mesh = parseStl(binary([...square, [0, 0, 0, 0, 0, 0, 1, 0, 0]]))
    expect(mesh).toEqual({ ...expected, dropped: 1 })
  })

  test.each([
    ["途中で切れたバイナリ", binary(square).slice(0, -1)],
    ["STL ではないファイル", strToU8("hello")],
    ["三角形が 0 枚", binary([])],
    ["頂点が足りない ASCII", strToU8("solid a\nfacet normal 0 0 0\nvertex 0 0 0\nendsolid")],
    ["数値ではない座標", binary([[NaN, 0, 0, 1, 0, 0, 0, 1, 0]])],
  ])("%s はエラーになる", (_, bytes) => {
    expect(() => parseStl(bytes)).toThrow()
  })
})

describe("OBJ の出力", () => {
  const part = (name: string, triangles: Triangle[]) => ({
    name,
    mesh: parseStl(binary(triangles)),
  })

  test("複数パーツの頂点番号が通し番号になる", () => {
    const triangle: Triangle = [0, 0, 0, 1, 0, 0, 0, 1.5, 0]
    expect(toObj([part("a", [triangle]), part("b c", [triangle])], asIs)).toBe(
      `# Converted from STL
o a
v 0 0 0
v 1 0 0
v 0 1.5 0
s off
f 1 2 3
o b_c
v 0 0 0
v 1 0 0
v 0 1.5 0
s off
f 4 5 6
`,
    )
  })

  test("Z が上の座標を、裏返さずに Y が上へ回す", () => {
    const obj = toObj([part("a", [[1, 2, 3, 4, 5, 6, 7, 8, 10]])], { zUpToYUp: true, scale: 1 })
    expect(obj).toContain("v 1 3 -2\nv 4 6 -5\nv 7 10 -8\ns off\nf 1 2 3\n")
  })

  test("倍率を掛け、余分な桁や指数表記を出さない", () => {
    const obj = toObj([part("a", [[0.1, 131.83, 0.0001, 1, 0, 0, 0, 1, 0]])], {
      zUpToYUp: false,
      scale: 0.001,
    })
    expect(obj).toContain("v 0.0001 0.13183 0.0000001\n")
  })
})

describe("ファイルの受け付け", () => {
  test("zip の中の STL だけを番号順に読む", () => {
    const zip = zipSync({
      "dir/10-脚.stl": binary(square),
      "dir/2-座面.STL": binary(square),
      "dir/readme.txt": strToU8("x"),
      "__MACOSX/dir/._2-座面.STL": strToU8("x"),
    })
    const { parts, errors } = loadFiles([{ name: "chair.zip", bytes: zip }])
    expect(parts.map((part) => part.name)).toEqual(["2-座面", "10-脚"])
    expect(errors).toEqual([])
  })

  test("UTF-8 の印がない zip でも日本語名が化けない", () => {
    const zip = zipSync({ "座面.stl": binary(square) })
    const view = new DataView(zip.buffer)
    for (let i = 0; i < zip.length - 4; i++) {
      const signature = view.getUint32(i, true)
      if (signature === 0x04034b50) view.setUint16(i + 6, 0, true)
      if (signature === 0x02014b50) view.setUint16(i + 8, 0, true)
    }
    expect(loadFiles([{ name: "a.zip", bytes: zip }]).parts[0]?.name).toBe("座面")
  })

  test("読めないファイルがあっても、残りは変換する", () => {
    const { parts, errors } = loadFiles([
      { name: "ok.stl", bytes: binary(square) },
      { name: "bad.stl", bytes: strToU8("x") },
      { name: "bad.zip", bytes: strToU8("x") },
      { name: "a.png", bytes: strToU8("x") },
    ])
    expect(parts.map((part) => part.name)).toEqual(["ok"])
    expect(errors).toHaveLength(3)
  })

  test("同名のパーツも、パーツ別の zip にすべて入る", () => {
    const { parts } = loadFiles([
      { name: "a.stl", bytes: binary(square) },
      { name: "a.stl", bytes: binary(square) },
    ])
    expect(Object.keys(unzipSync(toObjZip(parts, asIs)))).toEqual(["a.obj", "a-2.obj"])
  })
})
