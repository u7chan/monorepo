import { resolve } from 'node:path'

export async function buildAssets() {
  const result = await Bun.build({ entrypoints: [resolve(import.meta.dir, 'client.tsx')], target: 'browser', minify: true })
  return {
    clientJs: await result.outputs[0].text(),
    css: await Bun.file(resolve(import.meta.dir, '../../public/style.css')).text(),
  }
}
