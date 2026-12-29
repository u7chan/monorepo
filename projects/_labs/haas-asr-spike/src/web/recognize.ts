import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode, RATE, wav } from '../audio'
import { MAX_SECONDS } from './limits'

const MODES = ['verbatim', 'intended']
const GRACE_SECONDS = 5

export class RecognizeError extends Error {
  constructor(
    readonly status: 400 | 413 | 502,
    message: string,
    readonly param: string | null = null,
  ) {
    super(message)
  }
}

export async function recognize(speechUrl: string, file: unknown, mode: unknown, signal: AbortSignal) {
  if (!(file instanceof File) || file.size === 0) throw new RecognizeError(400, '音声がありません。', 'file')
  if (typeof mode !== 'string' || !MODES.includes(mode)) throw new RecognizeError(400, '書き方の指定が不正です。', 'transcript_mode')

  const started = performance.now()
  let pcm: Int16Array
  const dir = await mkdtemp(join(tmpdir(), 'haas-asr-'))
  try {
    // Safari の MP4 は末尾に索引があり、パイプでは読めない
    const path = join(dir, 'recording')
    await Bun.write(path, file)
    pcm = await decode(path, RATE, [], MAX_SECONDS + GRACE_SECONDS + 1)
  } catch {
    throw new RecognizeError(400, '音声を読み取れませんでした。', 'file')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const audioSeconds = pcm.length / RATE
  if (audioSeconds === 0) throw new RecognizeError(400, '音声がありません。', 'file')
  if (audioSeconds > MAX_SECONDS + GRACE_SECONDS) throw new RecognizeError(413, `音声は ${MAX_SECONDS} 秒までです。`, 'file')

  // chunking_strategy は文字の欠落が増えたため付けない（README 参照）
  const form = new FormData()
  form.set('file', new File([wav(pcm)], 'audio.wav'))
  form.set('transcript_mode', mode)
  let response: Response
  try {
    response = await fetch(`${speechUrl}/v1/audio/transcriptions`, { method: 'POST', body: form, signal })
  } catch {
    throw new RecognizeError(502, '文字起こしサーバーに接続できません。speech serve が起動しているか確認してください。')
  }
  if (!response.ok) throw new RecognizeError(502, `文字起こしに失敗しました（${response.status}）。`)
  const { text } = (await response.json()) as { text: string }
  return { text, audioSeconds, processSeconds: (performance.now() - started) / 1000 }
}
