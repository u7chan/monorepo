import { join } from 'node:path'
import { Hono } from 'hono'

const clientDir = join(import.meta.dir, '../client')

const files = [
  ['/manifest.webmanifest', 'manifest.webmanifest', 'application/manifest+json', 'no-cache'],
  ['/favicon.ico', 'assets/favicon.ico', 'image/x-icon'],
  ['/apple-touch-icon.png', 'assets/apple-touch-icon.png', 'image/png'],
  ['/icons/favicon-32.png', 'assets/favicon-32.png', 'image/png'],
  ['/icons/icon-192.png', 'assets/icon-192.png', 'image/png'],
  ['/icons/icon-512.png', 'assets/icon-512.png', 'image/png'],
  ['/icons/icon-maskable-512.png', 'assets/icon-maskable-512.png', 'image/png'],
] as const

export function createIcons() {
  const icons = new Hono()
  for (const [path, file, type, cache = 'public, max-age=86400'] of files)
    icons.get(
      path,
      () =>
        new Response(Bun.file(join(clientDir, file)), {
          headers: { 'Content-Type': type, 'Cache-Control': cache },
        }),
    )
  return icons
}
