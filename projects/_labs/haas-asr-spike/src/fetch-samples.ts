import { mkdir } from 'node:fs/promises'
import { SAMPLES } from './samples'

const COUNT = 80
const BASE = 'https://huggingface.co/datasets/google/fleurs/resolve/main/data/ja_jp'

await mkdir(SAMPLES, { recursive: true })
const tsv = await fetch(`${BASE}/test.tsv`)
if (!tsv.ok) throw new Error(`test.tsv: ${tsv.status}`)
await Bun.write(`${SAMPLES}/test.tsv`, tsv)

const archive = await fetch(`${BASE}/audio/test.tar.gz`)
if (!archive.ok || !archive.body) throw new Error(`test.tar.gz: ${archive.status}`)
const reader = archive.body.pipeThrough(new DecompressionStream('gzip')).getReader()
let buffer = new Uint8Array(0)
async function take(size: number): Promise<Uint8Array> {
  const parts = [buffer]
  let length = buffer.length
  while (length < size) {
    const { done, value } = await reader.read()
    if (done) throw new Error('Archive ended early')
    parts.push(value)
    length += value.length
  }
  const all = Buffer.concat(parts)
  buffer = new Uint8Array(all.subarray(size))
  return new Uint8Array(all.subarray(0, size))
}

let saved = 0
while (saved < COUNT) {
  const header = Buffer.from(await take(512))
  const field = (start: number, end: number) => header.toString('utf8', start, end).split('\0')[0].trim()
  const size = Number.parseInt(field(124, 136), 8) || 0
  const body = await take(Math.ceil(size / 512) * 512)
  const name = field(0, 100).split('/').at(-1)!
  if (/^\d+\.wav$/.test(name)) {
    await Bun.write(`${SAMPLES}/${name}`, body.subarray(0, size))
    saved++
  }
}
await reader.cancel()
console.log(`Saved ${saved} clips to samples/`)
