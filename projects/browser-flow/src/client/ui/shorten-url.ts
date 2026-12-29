import { readablePath } from '../../shared/describe'

const maxLength = 36
const minTailLength = 16

export function shortenUrl(url: string): string {
  if (!URL.canParse(url)) return url
  const { protocol, host, pathname, search, hash } = new URL(url)
  if (!/^https?:$/.test(protocol)) return url
  const path = readablePath(pathname)
  const rest = readablePath(search + hash)
  const whole = `${host}${path === '/' && !rest ? '' : path}${rest}`
  if (whole.length <= maxLength) return whole
  const last = /[^/]*\/?$/.exec(path)![0]
  const tail = Array.from(last + rest)
  const hasMiddle = path.length > last.length + 1
  const room = Math.max(minTailLength, maxLength - host.length - 3)
  if (tail.length <= room) return `${host}/${hasMiddle ? '…/' : ''}${tail.join('')}`
  return `${host}/…${tail.slice(-room).join('')}`
}
