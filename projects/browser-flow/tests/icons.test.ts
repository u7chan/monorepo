import { describe, expect, it } from 'bun:test'
import { createApp } from '../src/server/app'
import { temporaryDir } from './helpers'

const base = 'http://127.0.0.1:3000'
const dir = await temporaryDir()
const app = createApp({
  hostname: '127.0.0.1',
  flowsDir: dir,
  dataDir: dir,
  keysDir: dir,
  secrets: {},
})

async function get(path: string) {
  const response = await app.request(base + path)
  expect(response.status).toBe(200)
  return response
}

async function pngSize(path: string) {
  const response = await get(path)
  expect(response.headers.get('Content-Type')).toBe('image/png')
  const bytes = Buffer.from(await response.arrayBuffer())
  expect(bytes.toString('latin1', 1, 4)).toBe('PNG')
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
}

describe('アイコンと manifest', () => {
  it('ログインしていなくても、ページが指すアイコンと manifest を返す', async () => {
    const html = await (await get('/')).text()
    const linked = (rel: string) => html.match(new RegExp(`rel="${rel}"[^>]*href="([^"]+)"`))![1]!
    expect(await pngSize(linked('icon'))).toBe('32x32')
    expect(await pngSize(linked('apple-touch-icon'))).toBe('180x180')
    const manifest = await get(linked('manifest'))
    expect(manifest.headers.get('Content-Type')).toBe('application/manifest+json')
  })

  it('manifest は、書いたとおりの大きさのアイコンを指す', async () => {
    const manifest = (await (await get('/manifest.webmanifest')).json()) as {
      icons: { src: string; sizes: string; purpose: string }[]
    }
    expect(manifest).toMatchObject({ start_url: '/', scope: '/', display: 'standalone' })
    expect(manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`)).toEqual([
      '192x192 any',
      '512x512 any',
      '512x512 maskable',
    ])
    for (const { src, sizes } of manifest.icons) expect(await pngSize(src)).toBe(sizes)
  })

  it('/favicon.ico は 16、32、48px を含む', async () => {
    const response = await get('/favicon.ico')
    expect(response.headers.get('Content-Type')).toBe('image/x-icon')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.readUInt16LE(4)).toBe(3)
    expect([0, 1, 2].map((index) => bytes[6 + index * 16])).toEqual([16, 32, 48])
  })
})
