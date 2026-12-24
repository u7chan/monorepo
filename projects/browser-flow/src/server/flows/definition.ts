import { parse, YAMLParseError } from 'yaml'
import { describeAction, describeTarget } from '../../shared/describe'
import type { Target } from '../../shared/types'
import { isLimit } from './fields'

type ValueType = 'text' | 'number'

export type ValueField = { target: Target; type: ValueType }

export type ListField = {
  css: string
  limit: number | null
  cells: { name: string | null; css: string; type: ValueType; many: boolean }[]
}

export type ExtractField = ValueField | ListField

export type FillInput =
  { from: 'secret' | 'credential'; name: string } | { from: 'value'; text: string }

export type Step =
  | { kind: 'goto'; path: string }
  | { kind: 'fill'; target: Target; input: FillInput }
  | { kind: 'click'; target: Target }
  | { kind: 'waitForUrl'; path: string }
  | { kind: 'extract'; fields: Map<string, ExtractField> }

export type Flow = {
  id: string
  name: string
  description: string
  baseUrl: string
  screenshots: boolean
  steps: Step[]
}

export class FlowDefinitionError extends Error {}

type Mapping = Record<string, unknown>

const stepKinds = ['goto', 'fill', 'click', 'waitForUrl', 'extract']
const targetKeys = ['label', 'role', 'name', 'text', 'css']
export const idPattern = /^[a-z0-9][a-z0-9-]*$/
const secretPattern = /^[A-Z][A-Z0-9_]*$/
export const credentialPattern = /^(?!\s)[^\p{C}]{1,40}(?<!\s)$/u

function fail(place: string, message: string): never {
  throw new FlowDefinitionError(place ? `${place}: ${message}` : message)
}

function mapping(value: unknown, place: string, allowedKeys?: string[]): Mapping {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(place, '「キー: 値」の形で書いてください')
  const unknownKey = allowedKeys && Object.keys(value).find((key) => !allowedKeys.includes(key))
  if (unknownKey)
    fail(place, `「${unknownKey}」は使えません（使えるもの: ${allowedKeys.join(', ')}）`)
  return value as Mapping
}

function text(source: Mapping, key: string, place: string): string {
  const value = source[key]
  if (typeof value !== 'string' || !value.trim())
    fail(place, `「${key}」を文字列で指定してください`)
  return value
}

function parseBaseUrl(value: string): string {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol))
    fail('', '「baseUrl」は http:// か https:// で始まる URL にしてください')
  if (value.replace(/\/$/, '') !== url.origin)
    fail('', '「baseUrl」にはパスなどを付けず、https://example.com の形で書いてください')
  return url.origin
}

function parsePath(value: unknown, baseUrl: string, place: string): string {
  if (typeof value !== 'string' || !value.startsWith('/'))
    fail(place, '「/」で始まるパスを指定してください')
  if (URL.parse(value, baseUrl)?.origin !== baseUrl)
    fail(place, 'baseUrl と同じサイトのパスだけを指定できます')
  return value
}

function parseTarget(source: Mapping, place: string): Target {
  const kinds = ['label', 'role', 'text', 'css'].filter((key) => key in source)
  if (kinds.length !== 1) fail(place, '要素は label, role, text, css のどれか1つで指定してください')
  if ('name' in source && !('role' in source))
    fail(place, '「name」は role と一緒に指定してください')
  switch (kinds[0]) {
    case 'label':
      return { by: 'label', label: text(source, 'label', place) }
    case 'role':
      return {
        by: 'role',
        role: text(source, 'role', place),
        ...('name' in source && { name: text(source, 'name', place) }),
      }
    case 'text':
      return { by: 'text', text: text(source, 'text', place) }
    default:
      return { by: 'css', css: text(source, 'css', place) }
  }
}

function parseType({ type = 'text' }: Mapping, place: string): ValueType {
  if (type !== 'text' && type !== 'number') fail(place, '「type」は text か number にしてください')
  return type
}

function parseList(source: Mapping, place: string): ListField {
  const field = mapping(source, place, ['list', 'limit', 'value', 'fields'])
  const { limit = null } = field
  if (limit !== null && !isLimit(limit)) fail(place, '「limit」は 1 以上の整数にしてください')
  if ('value' in field === 'fields' in field)
    fail(place, '一覧の中で取得するものは value か fields のどちらか1つで指定してください')
  const parseCell = (name: string | null, raw: unknown) => {
    const cellPlace = `${place} の「${name ?? 'value'}」`
    const cell = mapping(raw, cellPlace, ['css', 'type', 'many'])
    const { many = false } = cell
    if (typeof many !== 'boolean') fail(cellPlace, '「many」は true か false にしてください')
    return { name, css: text(cell, 'css', cellPlace), type: parseType(cell, cellPlace), many }
  }
  const cells =
    'value' in field
      ? [parseCell(null, field.value)]
      : Object.entries(mapping(field.fields, `${place} の「fields」`)).map(([name, raw]) =>
          parseCell(name, raw),
        )
  if (!cells.length) fail(place, '「fields」に取得する項目を1つ以上書いてください')
  const listPlace = `${place} の「list」`
  return { css: text(mapping(field.list, listPlace, ['css']), 'css', listPlace), limit, cells }
}

function parseFields(value: unknown, place: string): Map<string, ExtractField> {
  const entries = Object.entries(mapping(value, place))
  if (!entries.length) fail(place, '取得する項目を1つ以上書いてください')
  return new Map(
    entries.map(([name, raw]): [string, ExtractField] => {
      const fieldPlace = `${place} の「${name}」`
      const source = mapping(raw, fieldPlace)
      if ('list' in source) return [name, parseList(source, fieldPlace)]
      const field = mapping(source, fieldPlace, [...targetKeys, 'type'])
      return [name, { target: parseTarget(field, fieldPlace), type: parseType(field, fieldPlace) }]
    }),
  )
}

function parseFillInput(source: Mapping, place: string): FillInput {
  if (['secret', 'credential', 'value'].filter((key) => key in source).length !== 1)
    fail(place, '入力する値は secret, credential, value のどれか1つで指定してください')
  if ('value' in source) return { from: 'value', text: text(source, 'value', place) }
  if ('credential' in source) {
    const name = text(source, 'credential', place)
    if (!credentialPattern.test(name))
      fail(place, '「credential」には、画面で登録した Key を 40 文字までで書いてください')
    return { from: 'credential', name }
  }
  const name = text(source, 'secret', place)
  if (!secretPattern.test(name))
    fail(place, '「secret」には値ではなく、大文字の環境変数名を書いてください')
  return { from: 'secret', name }
}

export function parseStep(value: unknown, index: number, baseUrl: string): Step {
  const position = `${index + 1}番目のステップ`
  const entries = Object.entries(mapping(value, position))
  const [kind, body] = entries[0] ?? []
  if (entries.length !== 1 || !kind) fail(position, '命令を1つだけ書いてください')
  const place = `${position}（${kind}）`
  switch (kind) {
    case 'goto':
    case 'waitForUrl':
      return { kind, path: parsePath(body, baseUrl, place) }
    case 'click':
      return { kind, target: parseTarget(mapping(body, place, targetKeys), place) }
    case 'fill': {
      const source = mapping(body, place, [...targetKeys, 'secret', 'credential', 'value'])
      return { kind, target: parseTarget(source, place), input: parseFillInput(source, place) }
    }
    case 'extract':
      return { kind, fields: parseFields(body, place) }
    default:
      fail(position, `「${kind}」という命令はありません（使えるもの: ${stepKinds.join(', ')}）`)
  }
}

function parseYaml(source: string): unknown {
  try {
    return parse(source)
  } catch (error) {
    if (!(error instanceof YAMLParseError))
      return fail('', 'YAML を読めません。* や & で始まる値は引用符で囲んでください')
    const line = error.linePos?.[0].line
    const reason =
      error.code === 'DUPLICATE_KEY' ? '同じキーが2回あります' : 'YAML の書き方が正しくありません'
    return fail(line ? `${line}行目` : '', reason)
  }
}

export function parseFlow(source: string): Flow {
  const keys = ['id', 'name', 'description', 'baseUrl', 'screenshots', 'steps']
  const root = mapping(parseYaml(source), '', keys)
  const id = text(root, 'id', '')
  if (!idPattern.test(id)) fail('', '「id」は英小文字、数字、ハイフンで書いてください')
  const baseUrl = parseBaseUrl(text(root, 'baseUrl', ''))
  const { screenshots = true } = root
  if (typeof screenshots !== 'boolean') fail('', '「screenshots」は true か false にしてください')
  if (!Array.isArray(root.steps) || !root.steps.length)
    fail('', '「steps」にステップを1つ以上書いてください')
  return {
    id,
    name: text(root, 'name', ''),
    description: 'description' in root ? text(root, 'description', '') : '',
    baseUrl,
    screenshots,
    steps: root.steps.map((step, index) => parseStep(step, index, baseUrl)),
  }
}

function requiredNames(flow: Flow, from: 'secret' | 'credential'): string[] {
  const names = flow.steps.flatMap((step) =>
    step.kind === 'fill' && step.input.from === from ? [step.input.name] : [],
  )
  return [...new Set(names)]
}

export const requiredSecrets = (flow: Flow) => requiredNames(flow, 'secret')

export const requiredCredentials = (flow: Flow) => requiredNames(flow, 'credential')

export function readablePath(path: string): string {
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return encoded
    }
  })
}

export function describeStep(step: Step, mask = (text: string) => text): string {
  // 読める形に直したあとだけで伏せない: 直すと、書かれたままのシークレットと一致しなくなる
  const path = (value: string) => mask(readablePath(mask(value)))
  switch (step.kind) {
    case 'goto':
      return `${path(step.path)} を開く`
    case 'fill':
      if (step.input.from === 'secret') return `${describeTarget(step.target)}に入力する`
      return describeAction({
        kind: 'fill',
        target: step.target,
        ...(step.input.from === 'value'
          ? { text: mask(step.input.text) }
          : { credential: step.input.name }),
      })
    case 'click':
      return describeAction(step)
    case 'waitForUrl':
      return `${path(step.path)} に移るのを待つ`
    case 'extract':
      return `${[...step.fields].map(([name, field]) => `「${name}」${'cells' in field ? '（一覧）' : ''}`).join('')}を取得する`
  }
}
