export const RATE = 16000

export async function decode(path: string, rate = RATE, filters: string[] = [], maxSeconds?: number): Promise<Int16Array> {
  const filter = filters.length ? ['-af', filters.join(',')] : []
  const limit = maxSeconds ? ['-t', String(maxSeconds)] : []
  const proc = Bun.spawn(
    ['ffmpeg', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', `file:${path}`, ...filter, ...limit, '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  const [pcm, error] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
  ])
  if ((await proc.exited) !== 0) throw new Error(`ffmpeg failed: ${error}`)
  return new Int16Array(pcm)
}

export function wav(pcm: Int16Array, rate = RATE): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.byteLength)
  const view = new DataView(out.buffer)
  const tag = (offset: number, text: string) => out.set(new TextEncoder().encode(text), offset)
  tag(0, 'RIFF')
  view.setUint32(4, 36 + pcm.byteLength, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, pcm.byteLength, true)
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44)
  return out
}

export function join(clips: Int16Array[], gapSeconds: number, rate = RATE): Int16Array {
  const gap = Math.round(gapSeconds * rate)
  const out = new Int16Array(clips.reduce((sum, clip) => sum + clip.length + gap, 0))
  let offset = 0
  for (const clip of clips) {
    out.set(clip, offset)
    offset += clip.length + gap
  }
  return out
}

export function level(pcm: Int16Array): Int16Array {
  const peak = pcm.reduce((max, value) => Math.max(max, Math.abs(value)), 1)
  return pcm.map((value) => Math.round((value * 0.7 * 32767) / peak))
}

export function addNoise(pcm: Int16Array, snrDb: number, random: () => number): Int16Array {
  const power = pcm.reduce((sum, value) => sum + value * value, 0) / pcm.length
  const sigma = Math.sqrt(power / 10 ** (snrDb / 10))
  return pcm.map((value) => {
    const gaussian = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
    return Math.max(-32768, Math.min(32767, Math.round(value + sigma * gaussian)))
  })
}

export function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}
