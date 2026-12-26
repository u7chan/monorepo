import { createProgram, uniformsOf } from "./gl"
import { laneColor } from "./palette"

const PITCH = 15
const BANDS = 24
const RIPPLES = 8
const RIPPLE_SECONDS = 0.7

const VERTEX = `
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(corner * 4.0 - 1.0, 0, 1);
}`

/** 1 画素を LED 1 粒とみなし、その明るさを求める。横はレーンの端から外側へ、縦は下から数える。 */
const LIGHT = `
uniform vec2 u_cells;
uniform float u_height;
uniform float u_gear;
uniform float u_beat;
uniform float u_bands[${BANDS}];
uniform vec4 u_ripples[${RIPPLES}];
uniform vec3 u_tints[${RIPPLES}];
out vec4 color;

void main() {
  // 左半分に左側、右半分に右側の粒を並べる
  float side = gl_FragCoord.x < u_cells.x * 0.5 ? -1.0 : 1.0;
  float outward = floor(mod(gl_FragCoord.x, u_cells.x * 0.5));
  vec2 center = (vec2(outward, floor(gl_FragCoord.y)) + 0.5) * ${PITCH}.0;
  float height = center.y / u_height;

  float band = u_bands[int(outward / (u_cells.x * 0.5) * float(${BANDS}))];
  float lit = smoothstep(0.02, -0.02, height - band * 0.55);
  vec3 warm = mix(vec3(1.0, 0.416, 0.169), vec3(0.957, 0.937, 0.902), smoothstep(0.0, 0.45, height));
  vec3 light = warm * lit * (0.16 + 0.2 * height + 0.1 * u_beat);

  vec2 position = vec2(side * (u_gear + center.x), center.y);
  for (int i = 0; i < ${RIPPLES}; i++) {
    float gap = distance(position, u_ripples[i].xy) - u_ripples[i].z;
    light += u_tints[i] * exp(-gap * gap / 1400.0) * u_ripples[i].w;
  }
  color = vec4(light, 1);
}`

const DOTS = `
uniform sampler2D u_lights;
uniform vec2 u_cells;
uniform float u_ratio;
uniform float u_middle;
uniform float u_gear;
out vec4 color;

void main() {
  vec2 point = vec2(gl_FragCoord.x / u_ratio - u_middle, gl_FragCoord.y / u_ratio);
  float outward = abs(point.x) - u_gear;
  if (outward < 0.0) {
    color = vec4(0, 0, 0, 1);
    return;
  }
  vec2 grid = vec2(outward, point.y) / ${PITCH}.0;
  ivec2 cell = ivec2(floor(grid));
  if (point.x > 0.0) cell.x += int(u_cells.x) / 2;
  vec3 light = texelFetch(u_lights, cell, 0).rgb;
  float brightest = max(light.r, max(light.g, light.b));
  float radius = mix(1.3, 3.4, clamp(brightest * 2.5, 0.0, 1.0));
  float dot = clamp((radius - length((fract(grid) - 0.5) * ${PITCH}.0)) * u_ratio + 0.5, 0.0, 1.0);
  color = vec4(vec3(0.035, 0.035, 0.04) + (light + 0.06) * dot, 1);
}`

export type WallFrame = {
  width: number
  height: number
  ratio: number
  /** レーン全体の左端と右端 */
  left: number
  right: number
  spectrum: Uint8Array | undefined
  /** 拍の頭で 1、そこから減っていく */
  beat: number
  time: number
}

/** レーンの外側に置く、大きな LED 表示板。音の帯域ごとの強さと、叩いたときの波紋を映す。 */
export class Wall {
  readonly #gl: WebGL2RenderingContext
  readonly #light
  readonly #dots
  readonly #vertices: WebGLVertexArrayObject
  readonly #texture: WebGLTexture
  readonly #target: WebGLFramebuffer
  #cells: [columns: number, rows: number] = [0, 0]
  readonly #bands = new Float32Array(BANDS)
  readonly #ripples = new Float32Array(RIPPLES * 4)
  readonly #tints = new Float32Array(RIPPLES * 3)
  readonly #origins = Array.from({ length: RIPPLES }, () => ({
    x: 0,
    y: 0,
    time: -1e9,
  }))
  #next = 0

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl
    const light = createProgram(gl, VERTEX, LIGHT)
    const dots = createProgram(gl, VERTEX, DOTS)
    this.#light = {
      program: light,
      ...uniformsOf(
        gl,
        light,
        "u_cells",
        "u_height",
        "u_gear",
        "u_beat",
        "u_bands",
        "u_ripples",
        "u_tints",
      ),
    }
    this.#dots = {
      program: dots,
      ...uniformsOf(gl, dots, "u_cells", "u_ratio", "u_middle", "u_gear"),
    }
    this.#vertices = gl.createVertexArray()
    this.#texture = gl.createTexture()
    this.#target = gl.createFramebuffer()
    gl.bindTexture(gl.TEXTURE_2D, this.#texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  }

  /** @param x レーンの中央から測った位置 */
  ripple(lane: number, x: number, y: number, time: number) {
    const slot = this.#next
    this.#next = (slot + 1) % RIPPLES
    this.#origins[slot] = { x, y, time }
    this.#tints.set(laneColor(lane), slot * 3)
  }

  draw({ width, height, ratio, left, right, spectrum, beat, time }: WallFrame) {
    const gl = this.#gl
    const middle = (left + right) / 2
    const gear = (right - left) / 2
    this.#resize(
      Math.max(
        Math.ceil((Math.max(middle, width - middle) - gear) / PITCH),
        1,
      ) * 2,
      Math.ceil(height / PITCH),
    )
    this.#updateBands(spectrum)
    this.#updateRipples(width, height, time)

    // 粒ごとの計算を画面の全画素で行うと、GPU の弱い端末で間に合わない
    const [columns, rows] = this.#cells
    gl.bindVertexArray(this.#vertices)
    gl.disable(gl.BLEND)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target)
    gl.viewport(0, 0, columns, rows)
    gl.useProgram(this.#light.program)
    gl.uniform2f(this.#light.u_cells, columns, rows)
    gl.uniform1f(this.#light.u_height, height)
    gl.uniform1f(this.#light.u_gear, gear)
    gl.uniform1f(this.#light.u_beat, beat)
    gl.uniform1fv(this.#light.u_bands, this.#bands)
    gl.uniform4fv(this.#light.u_ripples, this.#ripples)
    gl.uniform3fv(this.#light.u_tints, this.#tints)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.useProgram(this.#dots.program)
    gl.bindTexture(gl.TEXTURE_2D, this.#texture)
    gl.uniform2f(this.#dots.u_cells, columns, rows)
    gl.uniform1f(this.#dots.u_ratio, ratio)
    gl.uniform1f(this.#dots.u_middle, middle)
    gl.uniform1f(this.#dots.u_gear, gear)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  #resize(columns: number, rows: number) {
    if (columns === this.#cells[0] && rows === this.#cells[1]) return
    this.#cells = [columns, rows]
    const gl = this.#gl
    gl.bindTexture(gl.TEXTURE_2D, this.#texture)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      columns,
      rows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    )
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.#texture,
      0,
    )
  }

  #updateRipples(width: number, height: number, time: number) {
    for (let slot = 0; slot < RIPPLES; slot++) {
      const { x, y, time: born } = this.#origins[slot]!
      const age = (time - born) / 1000 / RIPPLE_SECONDS
      const index = slot * 4
      this.#ripples[index] = x
      this.#ripples[index + 1] = height - y
      this.#ripples[index + 2] = age * width * 0.75
      this.#ripples[index + 3] = age < 1 ? (1 - age) ** 2 * 0.5 : 0
    }
  }

  #updateBands(spectrum: Uint8Array | undefined) {
    for (let band = 0; band < BANDS; band++) {
      let level = 0
      if (spectrum) {
        // 音程の聞こえ方に合わせ、高い帯域ほど広い範囲をまとめる
        const from = Math.floor(spectrum.length ** (band / BANDS))
        const to = Math.max(
          Math.floor(spectrum.length ** ((band + 1) / BANDS)),
          from + 1,
        )
        for (let i = from; i < to && i < spectrum.length; i++) {
          level = Math.max(level, spectrum[i]! / 255)
        }
      }
      this.#bands[band] = Math.max(level ** 1.6, this.#bands[band]! * 0.88)
    }
  }
}
