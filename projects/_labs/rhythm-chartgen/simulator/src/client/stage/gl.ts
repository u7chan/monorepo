export function createProgram(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(
      shader,
      `#version 300 es\nprecision highp float;\n${source}`,
    )
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const logs = gl
      .getAttachedShaders(program)!
      .map((s) => gl.getShaderInfoLog(s))
    throw new Error([gl.getProgramInfoLog(program), ...logs].join("\n"))
  }
  return program
}

/** uniform の場所を名前で引けるようにする。 */
export function uniformsOf<Name extends string>(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  ...names: Name[]
) {
  return Object.fromEntries(
    names.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Record<Name, WebGLUniformLocation | null>
}
