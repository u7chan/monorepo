import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import * as z from 'zod/v4'
import type { PageField } from '../../shared/types'
import { idPattern, readPageFlow, type Flow } from './definition'
import { saveFlow } from './edit'
import { filesIn } from './load'

const text = z.string()
const place = {
  label: text.optional(),
  role: text.optional(),
  name: text.optional(),
  text: text.optional(),
  css: text.optional(),
}
const cell = z.strictObject({ css: text, many: z.boolean().optional() })
const list = { list: z.strictObject({ css: text }), limit: z.number().optional() }
const field = z.union([
  z.strictObject({ css: text }),
  z.strictObject({ ...list, value: cell }),
  z.strictObject({ ...list, fields: z.record(text, cell) }),
])
const action = z.union([
  z.strictObject({ click: z.strictObject(place) }),
  z.strictObject({
    fill: z.strictObject({ ...place, value: text.optional(), credential: text.optional() }),
  }),
])
const extract = z.strictObject({ extract: z.record(text, field) })

// 知らないキーを捨てて変換しない: 手書きの secret や waitForUrl が消え、違う動きのフローになる
const yamlFlow = z.strictObject({
  id: text.regex(idPattern),
  name: text,
  description: text.optional(),
  baseUrl: text,
  screenshots: z.boolean().optional(),
  steps: z.tuple([z.strictObject({ goto: text.startsWith('/') })], z.union([action, extract])),
})

function toTarget({ label, role, name, text, css }: z.infer<z.ZodObject<typeof place>>) {
  if (label !== undefined) return { by: 'label', label }
  if (role !== undefined) return { by: 'role', role, name }
  return text === undefined ? { by: 'css', css } : { by: 'text', text }
}

function toAction(step: z.infer<typeof action>) {
  if ('click' in step) return { kind: 'click', target: toTarget(step.click) }
  const { value, credential } = step.fill
  return { kind: 'fill', target: toTarget(step.fill), text: value, credential }
}

function toField([name, source]: [string, z.infer<typeof field>]) {
  if ('css' in source) return { name, css: source.css }
  const { limit = null } = source
  const cells =
    'value' in source
      ? [{ name: '', ...source.value }]
      : Object.entries(source.fields).map(([name, cell]) => ({ name, ...cell }))
  return {
    name,
    css: source.list.css,
    list: { limit, cells, ...('value' in source && { plain: true }) },
  } as PageField
}

export function convertYamlFlow(source: string): Flow | null {
  const { data } = yamlFlow.safeParse(parse(source))
  if (!data) return null
  const { id, baseUrl, steps, ...rest } = data
  const [{ goto }, ...others] = steps
  const last = others.pop()
  if (!last || !('extract' in last)) return null
  const definition = readPageFlow({
    ...rest,
    url: baseUrl + goto,
    actions: others.map((step) => ('extract' in step ? null : toAction(step))),
    fields: Object.entries(last.extract).map(toField),
  })
  return definition && { id, definition }
}

export async function migrateYamlFlows(dir: string) {
  for (const file of await filesIn(dir, /\.ya?ml$/)) {
    const path = join(dir, file)
    try {
      const flow = convertYamlFlow(await readFile(path, 'utf8'))
      if (!flow) continue
      await saveFlow(dir, flow.definition, flow.id)
      await rename(path, `${path}.bak`)
      console.log(`${file} を JSON に変換しました`)
    } catch (error) {
      // 起動を止めない: 変換できなかったファイルは、一覧で知らせる
      console.error(`${file} を JSON に変換できませんでした`, error)
    }
  }
}
