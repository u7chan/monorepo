import { createProgram, uniformsOf } from "./gl"
import { glyphOf } from "./glyphs"
import type { Color } from "./palette"

const CAPACITY = 4096
const FLOATS = 13

const BOX = 0
const FADE = 1
const RING = 2
const GLOW = 3
const GLYPH = 4

const VERTEX = `
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec4 a_style;
layout(location = 3) in float a_additive;
uniform vec2 u_size;
out vec2 v_point;
flat out vec2 v_half;
flat out vec4 v_color;
flat out vec4 v_style;
flat out float v_additive;

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) - 0.5;
  v_half = a_rect.zw * 0.5;
  // 縁のアンチエイリアスが切れないよう、図形より 1px ずつ広く塗る
  v_point = corner * (a_rect.zw + 2.0);
  vec2 position = a_rect.xy + v_half + v_point;
  gl_Position = vec4(position / u_size * vec2(2, -2) + vec2(-1, 1), 0, 1);
  v_color = a_color;
  v_style = a_style;
  v_additive = a_additive;
}`

const FRAGMENT = `
in vec2 v_point;
flat in vec2 v_half;
flat in vec4 v_color;
flat in vec4 v_style;
flat in float v_additive;
uniform float u_ratio;
out vec4 color;

float box(vec2 point, vec2 extent, float radius) {
  vec2 q = abs(point) - extent + radius;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
}

float cover(float distance) {
  return clamp(0.5 - distance * u_ratio, 0.0, 1.0);
}

float glyph() {
  vec2 grid = (v_point + v_half) / (v_half * 2.0) * vec2(5, 7);
  ivec2 cell = ivec2(floor(grid));
  if (cell.x < 0 || cell.x > 4 || cell.y < 0 || cell.y > 6) return 0.0;
  int rows = cell.y < 4 ? int(v_style.y) >> (3 - cell.y) * 5 : int(v_style.z) >> (6 - cell.y) * 5;
  if ((rows >> (4 - cell.x) & 1) == 0) return 0.0;
  float size = v_half.x * 0.4;
  return cover(box((fract(grid) - 0.5) * size, vec2(size * 0.43), size * 0.18));
}

void main() {
  int kind = int(v_style.x);
  vec3 rgb = v_color.rgb;
  float alpha = v_color.a;
  float height = v_point.y / v_half.y;

  if (kind == ${BOX}) {
    alpha *= cover(box(v_point, v_half, v_style.y));
    rgb *= 1.0 - v_style.z * smoothstep(-1.0, 1.0, height);
  } else if (kind == ${FADE}) {
    alpha *= cover(box(v_point, v_half, 0.0));
    alpha *= pow(clamp(0.5 + 0.5 * height * v_style.y, 0.0, 1.0), v_style.z);
  } else if (kind == ${RING}) {
    alpha *= cover(abs(box(v_point, v_half - v_style.z, v_style.y)) - v_style.z);
  } else if (kind == ${GLOW}) {
    vec2 q = v_point / v_half;
    alpha *= pow(max(1.0 - dot(q, q), 0.0), 2.0);
  } else {
    alpha *= glyph();
  }
  color = vec4(rgb * alpha, alpha * (1.0 - v_additive));
}`

/** 図形を溜めて、1 回の描画命令でまとめて描く。座標は CSS px で、左上が原点。 */
export class Sprites {
  readonly #gl: WebGL2RenderingContext
  readonly #program: WebGLProgram
  readonly #uniforms
  readonly #vertices: WebGLVertexArrayObject
  readonly #buffer: WebGLBuffer
  readonly #data = new Float32Array(CAPACITY * FLOATS)
  #count = 0
  /** 真の間に足した図形は、下の色に光として加算する */
  additive = false

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl
    this.#program = createProgram(gl, VERTEX, FRAGMENT)
    this.#uniforms = uniformsOf(gl, this.#program, "u_size", "u_ratio")
    this.#vertices = gl.createVertexArray()
    this.#buffer = gl.createBuffer()
    gl.bindVertexArray(this.#vertices)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.#data.byteLength, gl.DYNAMIC_DRAW)
    let offset = 0
    for (const [location, size] of [4, 4, 4, 1].entries()) {
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(
        location,
        size,
        gl.FLOAT,
        false,
        FLOATS * 4,
        offset,
      )
      gl.vertexAttribDivisor(location, 1)
      offset += size * 4
    }
  }

  box(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Color,
    alpha = 1,
    radius = 0,
    shade = 0,
  ) {
    this.#push(x, y, w, h, color, alpha, BOX, radius, shade)
  }

  /** 縦方向に消えていく面。direction が 1 なら下ほど、-1 なら上ほど濃い。 */
  fade(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Color,
    alpha: number,
    direction: 1 | -1,
    curve = 1,
  ) {
    this.#push(x, y, w, h, color, alpha, FADE, direction, curve)
  }

  ring(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Color,
    alpha: number,
    radius: number,
    thickness: number,
  ) {
    this.#push(x, y, w, h, color, alpha, RING, radius, thickness / 2)
  }

  glow(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Color,
    alpha: number,
  ) {
    this.#push(x, y, w, h, color, alpha, GLOW, 0, 0)
  }

  /** ドット文字。(x, y) は文字列の中心、dot は 1 ドットの大きさ。 */
  text(
    text: string,
    x: number,
    y: number,
    dot: number,
    color: Color,
    alpha = 1,
  ) {
    let left = x - ((text.length * 6 - 1) * dot) / 2
    for (const character of text) {
      const glyph = glyphOf(character)
      if (glyph) {
        this.#push(
          left,
          y - dot * 3.5,
          dot * 5,
          dot * 7,
          color,
          alpha,
          GLYPH,
          glyph.upper,
          glyph.lower,
        )
      }
      left += dot * 6
    }
  }

  flush(width: number, height: number, ratio: number) {
    const gl = this.#gl
    gl.useProgram(this.#program)
    gl.uniform2f(this.#uniforms.u_size, width, height)
    gl.uniform1f(this.#uniforms.u_ratio, ratio)
    gl.bindVertexArray(this.#vertices)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.#data, 0, this.#count * FLOATS)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#count)
    this.#count = 0
  }

  #push(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Color,
    alpha: number,
    kind: number,
    a: number,
    b: number,
  ) {
    if (alpha <= 0 || this.#count === CAPACITY) return
    const data = this.#data
    let i = this.#count++ * FLOATS
    data[i++] = x
    data[i++] = y
    data[i++] = w
    data[i++] = h
    data[i++] = color[0]
    data[i++] = color[1]
    data[i++] = color[2]
    data[i++] = alpha
    data[i++] = kind
    data[i++] = a
    data[i++] = b
    data[i++] = 0
    data[i] = this.additive ? 1 : 0
  }
}
