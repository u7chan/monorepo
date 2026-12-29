import { resolve } from 'node:path'

export const SAMPLES = resolve(import.meta.dir, '../samples')
export type Sample = { path: string; text: string }

export async function loadSamples(limit: number): Promise<Sample[]> {
  const tsv = await Bun.file(`${SAMPLES}/test.tsv`).text()
  const texts = new Map(tsv.trim().split('\n').map((line) => {
    const columns = line.split('\t')
    return [columns[1], columns[2]] as const
  }))
  const names = [...new Bun.Glob('*.wav').scanSync(SAMPLES)].filter((name) => texts.has(name)).sort()
  if (names.length === 0) throw new Error('No samples. Run: bun run samples')
  return names.slice(0, limit).map((name) => ({ path: `${SAMPLES}/${name}`, text: texts.get(name)! }))
}
