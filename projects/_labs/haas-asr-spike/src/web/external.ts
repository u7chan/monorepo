import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { KeyStore } from './keys'
import { recognize, RecognizeError } from './recognize'

const MAX_REQUESTS = 2
// 0 にすると、圧縮時に付く無音のせいで 60 秒ちょうどの音声も弾かれる
const GRACE_SECONDS = 0.5
const RETRY_SECONDS = 20

type Status = 400 | 401 | 413 | 429 | 502

const fail = (c: Context, status: Status, code: string, message: string, param: string | null = null) => {
  const type = status === 429 ? 'rate_limit_error' : status >= 500 ? 'server_error' : 'invalid_request_error'
  return c.json({ error: { message, type, param, code } }, status)
}

export function createExternalApi({ speechUrl, keys }: { speechUrl: string; keys: KeyStore }) {
  const app = new Hono()
  let active = 0

  app.use(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const token = /^Bearer (\S+)$/i.exec(c.req.header('Authorization') ?? '')?.[1]
    if (!token || !keys.verify(token)) {
      c.header('WWW-Authenticate', 'Bearer')
      return fail(c, 401, 'invalid_api_key', 'API キーが正しくないか、停止されています。')
    }
    await next()
  })

  app.post(
    '/audio/transcriptions',
    async (c, next) => {
      if (active >= MAX_REQUESTS) {
        c.header('Retry-After', String(RETRY_SECONDS))
        return fail(c, 429, 'too_many_requests', '混み合っています。しばらくしてからもう一度送ってください。')
      }
      active++
      try {
        await next()
      } finally {
        active--
      }
    },
    bodyLimit({ maxSize: 25 * 1024 * 1024, onError: (c) => fail(c, 413, 'file_too_large', '音声は 25 MB までです。', 'file') }),
    async (c) => {
      const body = await c.req.parseBody().catch(() => null)
      if (!body) return fail(c, 400, 'invalid_form', 'multipart/form-data で送ってください。')
      const format = body.response_format ?? 'json'
      if (format !== 'json' && format !== 'text') {
        return fail(c, 400, 'unsupported_value', 'response_format は json か text にしてください。', 'response_format')
      }
      if (body.stream === 'true') return fail(c, 400, 'unsupported_value', 'stream には対応していません。', 'stream')
      if (body.language && body.language !== 'ja') {
        return fail(c, 400, 'unsupported_value', '対応している言語は日本語（ja）だけです。', 'language')
      }
      try {
        const { text } = await recognize(speechUrl, body.file, body.transcript_mode ?? 'verbatim', GRACE_SECONDS, c.req.raw.signal)
        return format === 'text' ? c.text(text) : c.json({ text })
      } catch (error) {
        if (!(error instanceof RecognizeError)) throw error
        return fail(c, error.status, error.status === 502 ? 'transcription_failed' : 'invalid_audio', error.message, error.param)
      }
    },
  )
  return app
}
