import { addNoise, decode, join, level, RATE, seeded, wav } from './audio'
import { errors } from './cer'
import { loadSamples, type Sample } from './samples'

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8080/v1'
const [suite = 'short', count = '20', only = ''] = Bun.argv.slice(2)
const samples = await loadSamples(Number(count))
const clips = await Promise.all(samples.map((sample) => decode(sample.path)))

async function recognize(pcm: Int16Array, fields: Record<string, string>) {
  const form = new FormData()
  form.set('file', new File([wav(pcm)], 'audio.wav'))
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  const start = performance.now()
  const response = await fetch(`${BASE}/audio/transcriptions`, { method: 'POST', body: form })
  const body = await response.json()
  if (!response.ok) throw new Error(`${response.status}: ${body.error?.message}`)
  return { text: body.text as string, seconds: (performance.now() - start) / 1000 }
}

async function measure(label: string, inputs: { pcm: Int16Array; text: string }[], fields = {}) {
  if (!label.startsWith(only)) return
  let cost = 0
  let deletions = 0
  let length = 0
  let audio = 0
  let elapsed = 0
  for (const { pcm, text } of inputs) {
    const result = await recognize(pcm, fields)
    const error = errors(text, result.text)
    cost += error.cost
    deletions += error.deletions
    length += error.length
    audio += pcm.length / RATE
    elapsed += result.seconds
    if (process.env.SHOW) console.error(`REF ${text}\nHYP ${result.text}\n`)
  }
  console.log([
    label.padEnd(24),
    `audio ${audio.toFixed(0)}s`,
    `time ${elapsed.toFixed(1)}s`,
    `${(audio / elapsed).toFixed(1)}x`,
    `CER ${((cost / length) * 100).toFixed(1)}%`,
    `deletions ${((deletions / length) * 100).toFixed(1)}%`,
  ].join('  '))
}

const pairs = (pcms: Int16Array[]) => pcms.map((pcm, i) => ({ pcm, text: samples[i].text }))
const VAD = { chunking_strategy: 'auto' }

if (suite === 'short') {
  await measure('verbatim', pairs(clips))
  await measure('intended', pairs(clips), { transcript_mode: 'intended' })
} else if (suite === 'long') {
  const long = [{ pcm: join(clips, 0.7), text: samples.map((s: Sample) => s.text).join('') }]
  await measure('vad', long, VAD)
  await measure('whole', long)
} else if (suite === 'minute') {
  const minutes: { clips: Int16Array[]; text: string; seconds: number }[] = []
  for (const [i, clip] of clips.entries()) {
    const seconds = clip.length / RATE + 0.7
    let last = minutes.at(-1)
    if (!last || last.seconds + seconds > 60) minutes.push((last = { clips: [], text: '', seconds: 0 }))
    last.clips.push(clip)
    last.text += samples[i].text
    last.seconds += seconds
  }
  const build = (edit: (clip: Int16Array) => Int16Array) =>
    minutes.map((minute) => ({ pcm: join(minute.clips.map(edit), 0.7), text: minute.text }))
  const inputs = build((clip) => clip)
  await measure('whole', inputs)
  await measure('vad', inputs, VAD)
  await measure('vad threshold 0.2', inputs, {
    'chunking_strategy[type]': 'server_vad',
    'chunking_strategy[threshold]': '0.2',
  })
  await measure('leveled vad', build(level), VAD)
} else if (suite === 'noise') {
  for (const snr of [10, 0]) {
    const random = seeded(1)
    await measure(`white noise ${snr}dB`, pairs(clips.map((clip) => addNoise(clip, snr, random))))
  }
} else {
  throw new Error(`Unknown suite: ${suite}`)
}
