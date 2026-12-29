import { decode, join } from './audio'
import { errors } from './cer'
import { loadSamples } from './samples'

const RATE = 24000
const CHUNK_MS = 40
const PADDING_MS = 300
const SILENCE_MS = 500
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8080/v1'
const samples = await loadSamples(Number(Bun.argv[2] ?? 4))
const pcm = join(await Promise.all(samples.map((sample) => decode(sample.path, RATE))), 1.5, RATE)

type Utterance = { start: number; end?: number; first?: number; completed?: number; text?: string; deltas: number }
const utterances = new Map<string, Utterance>()
const socket = new WebSocket(`${BASE.replace(/^http/, 'ws')}/realtime`)
const ready = Promise.withResolvers<void>()
let origin = 0
const elapsed = () => performance.now() - origin

socket.onerror = () => ready.reject(new Error('WebSocket failed'))
socket.onmessage = ({ data }) => {
  const event = JSON.parse(data)
  const utterance = utterances.get(event.item_id)
  if (process.env.SHOW) console.error(Math.round(elapsed()), event.type, event.audio_start_ms ?? event.audio_end_ms ?? event.delta ?? event.transcript ?? '')
  switch (event.type) {
    case 'session.updated':
      ready.resolve()
      break
    case 'error':
      console.error(event.error)
      process.exit(1)
    case 'input_audio_buffer.speech_started':
      utterances.set(event.item_id, { start: event.audio_start_ms + PADDING_MS, deltas: 0 })
      break
    case 'input_audio_buffer.speech_stopped':
      utterance!.end = event.audio_end_ms - PADDING_MS
      break
    case 'conversation.item.input_audio_transcription.delta':
      utterance!.first ??= elapsed()
      utterance!.deltas++
      break
    case 'conversation.item.input_audio_transcription.completed':
      utterance!.completed = elapsed()
      utterance!.text = event.transcript
  }
}
await new Promise((resolve) => { socket.onopen = resolve })
socket.send(JSON.stringify({
  type: 'session.update',
  session: { type: 'transcription', audio: { input: {
    format: { type: 'audio/pcm', rate: RATE },
    transcription: { language: 'ja' },
    turn_detection: { type: 'server_vad', prefix_padding_ms: PADDING_MS, silence_duration_ms: SILENCE_MS },
  } } },
}))
await ready.promise

const size = (RATE * CHUNK_MS) / 1000
origin = performance.now()
for (let i = 0; i * size < pcm.length; i++) {
  await Bun.sleep(Math.max(0, (i + 1) * CHUNK_MS - elapsed()))
  const part = pcm.slice(i * size, (i + 1) * size)
  socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.from(part.buffer).toString('base64') }))
}
const deadline = performance.now() + 15000
while ([...utterances.values()].some((u) => u.completed === undefined) && performance.now() < deadline) await Bun.sleep(50)
socket.close()

const all = [...utterances.values()]
const done = all.filter((u) => u.completed !== undefined && u.end !== undefined)
const stats = (values: number[]) => {
  const sorted = values.sort((a, b) => a - b)
  return `median ${Math.round(sorted[Math.floor(sorted.length / 2)])}ms  max ${Math.round(sorted.at(-1)!)}ms`
}
const error = errors(samples.map((s) => s.text).join(''), done.map((u) => u.text).join(''))
console.log(`audio ${(pcm.length / RATE).toFixed(0)}s  utterances ${done.length}/${all.length}  deltas ${all.reduce((n, u) => n + u.deltas, 0)}`)
console.log(`speech start -> first text   ${stats(done.filter((u) => u.first !== undefined).map((u) => u.first! - u.start))}`)
console.log(`speech end -> completed      ${stats(done.map((u) => u.completed! - u.end!))}`)
console.log(`text before speech end       ${done.filter((u) => u.first !== undefined && u.first < u.end!).length}/${done.length}`)
console.log(`CER ${((error.cost / error.length) * 100).toFixed(1)}%`)
