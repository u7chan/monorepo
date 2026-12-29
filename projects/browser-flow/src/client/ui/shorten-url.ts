import { readablePath } from '../../shared/describe'

const maxLength = 36
const minTailLength = 16

export type ShortUrl = { host: string; tail: string }

export function shortenUrl(url: string): ShortUrl {
  if (!URL.canParse(url)) return { host: '', tail: url }
  const { protocol, host, pathname, search, hash } = new URL(url)
  if (!/^https?:$/.test(protocol)) return { host: '', tail: url }
  const path = readablePath(pathname)
  const rest = readablePath(search + hash)
  const whole = `${path === '/' && !rest ? '' : path}${rest}`
  if (host.length + whole.length <= maxLength) return { host, tail: whole }
  const last = /[^/]*\/?$/.exec(path)![0]
  const tail = Array.from(last + rest)
  const hasMiddle = path.length > last.length + 1
  const room = Math.max(minTailLength, maxLength - host.length - 3)
  if (tail.length <= room) return { host, tail: `/${hasMiddle ? '…/' : ''}${tail.join('')}` }
  return { host, tail: `/…${tail.slice(-room).join('')}` }
}
