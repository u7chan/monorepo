/**
 * テスト用の最小限かつ仕様準拠のバイナリ GLB 2.0（1m x 1m x 1m の四角錐メッシュ）を生成する。
 */
export function createSamplePyramidGlb(): Uint8Array<ArrayBuffer> {
  // 5 頂点の四角錐 (底面 Y=0, 頂点 Y=1.2)
  const positions = new Float32Array([
    -0.5,
    0.0,
    -0.5, // 0
    0.5,
    0.0,
    -0.5, // 1
    0.5,
    0.0,
    0.5, // 2
    -0.5,
    0.0,
    0.5, // 3
    0.0,
    1.2,
    0.0, // 4 (apex)
  ])
  // 6 三角形 (底面2 + 側面4, CCW 外向き)
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3, 3, 2, 4, 2, 1, 4, 1, 0, 4, 0, 3, 4,
  ])

  const posBytes = new Uint8Array(positions.buffer)
  const idxBytes = new Uint8Array(indices.buffer)
  const idxPaddedLen = Math.ceil(idxBytes.byteLength / 4) * 4
  const binLen = posBytes.byteLength + idxPaddedLen
  const binChunk = new Uint8Array(binLen)
  binChunk.set(posBytes, 0)
  binChunk.set(idxBytes, posBytes.byteLength)

  const gltfJson = {
    asset: { version: "2.0", generator: "mesh-preview-mcp-test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "pyramid_body", mesh: 0 }],
    meshes: [
      {
        name: "pyramid_body",
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: "cobalt",
        pbrMetallicRoughness: {
          baseColorFactor: [0.24, 0.52, 0.92, 1.0],
          metallicFactor: 0.15,
          roughnessFactor: 0.45,
        },
      },
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: posBytes.byteLength,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: posBytes.byteLength,
        byteLength: idxBytes.byteLength,
        target: 34963,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 5,
        type: "VEC3",
        min: [-0.5, 0.0, -0.5],
        max: [0.5, 1.2, 0.5],
      },
      {
        bufferView: 1,
        componentType: 5123,
        count: 18,
        type: "SCALAR",
      },
    ],
  }

  const rawJson = new TextEncoder().encode(JSON.stringify(gltfJson))
  const jsonPaddedLen = Math.ceil(rawJson.byteLength / 4) * 4
  const jsonChunk = new Uint8Array(jsonPaddedLen)
  jsonChunk.fill(0x20) // GLB spec: JSON チャンクは空白 (0x20) で 4 バイト境界埋め
  jsonChunk.set(rawJson, 0)

  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binLen
  const glb = new Uint8Array(totalLen)
  const view = new DataView(glb.buffer)

  // Header
  view.setUint32(0, 0x46546c67, true) // "glTF"
  view.setUint32(4, 2, true) // version 2
  view.setUint32(8, totalLen, true)

  // JSON chunk
  view.setUint32(12, jsonPaddedLen, true)
  view.setUint32(16, 0x4e4f534a, true) // "JSON"
  glb.set(jsonChunk, 20)

  // BIN chunk
  const binOffset = 20 + jsonPaddedLen
  view.setUint32(binOffset, binLen, true)
  view.setUint32(binOffset + 4, 0x004e4942, true) // "BIN\0"
  glb.set(binChunk, binOffset + 8)

  return glb
}
