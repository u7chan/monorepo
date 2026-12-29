import { describeAction } from '../../shared/describe'
import { repeatedKeys, takesOf } from '../../shared/fields'
import { isPageUrl, normalizePageUrl } from '../../shared/page-url'
import type { PageAction, PageField, PageFlow, PageMove } from '../../shared/types'
import { isText, readActions } from './actions'
import { readFields, toCell } from './fields'

export type Flow = { id: string; definition: PageFlow }

export type Step = PageMove | PageAction

export class FlowDefinitionError extends Error {}

export const idPattern = /^[a-z0-9][a-z0-9-]*$/

const isComplete = ({ name, css, list }: PageField): boolean =>
  isText(name) &&
  isText(css) &&
  (!list ||
    (list.cells.length > 0 &&
      (!list.plain || list.cells.length === 1) &&
      list.cells.every((cell) => isText(cell.css) && (list.plain || isText(cell.name)))))

const trimNames = ({ name, css, list }: PageField): PageField => ({
  name: name.trim(),
  css,
  ...(list && {
    list: {
      ...list,
      cells: list.cells.map((cell) =>
        toCell({ ...cell, name: list.plain ? '' : cell.name.trim() }),
      ),
    },
  }),
})

const trimTake = ({ fields, group }: Pick<PageFlow, 'fields' | 'group'>) => ({
  fields: fields.map(trimNames),
  ...(group !== undefined && { group: group.trim() }),
})

export function readPageFlow(value: unknown): PageFlow | null {
  const { url, name, description = '', screenshots = true, ...rest } = Object(value)
  const fields = readFields(rest.fields)
  const actions = readActions(rest.actions)
  const group = fields?.length ? rest.group : undefined
  const takes = actions && fields && takesOf({ actions, fields, group })
  if (
    !actions ||
    !fields ||
    !takes?.some((take) => take.fields.length) ||
    !takes.every(
      (take) => (take.group === undefined || isText(take.group)) && take.fields.every(isComplete),
    ) ||
    actions.some((action) => action.kind === 'extract' && !action.fields.length) ||
    !isText(url) ||
    !isText(name) ||
    typeof description !== 'string' ||
    typeof screenshots !== 'boolean'
  )
    return null
  return {
    url: normalizePageUrl(url),
    name: name.trim(),
    description: description.trim(),
    actions: actions.map((action) =>
      action.kind === 'extract' ? { ...action, ...trimTake(action) } : action,
    ),
    ...trimTake({ fields, group }),
    screenshots,
  }
}

const hasSameName = (items: { name: string }[]) =>
  new Set(items.map(({ name }) => name)).size < items.length

export function checkFlow(flow: PageFlow): PageFlow {
  if (!isPageUrl(flow.url))
    throw new FlowDefinitionError('http:// か https:// で始まる URL を入れてください')
  const takes = takesOf(flow)
  const cells = takes.flatMap(({ fields }) =>
    fields.flatMap(({ list }) => (list && !list.plain ? [list.cells] : [])),
  )
  if (repeatedKeys(takes).length || cells.some(hasSameName))
    throw new FlowDefinitionError('値の名前が重なっています')
  return flow
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source)
  } catch {
    throw new FlowDefinitionError('JSON を読めません')
  }
}

export function parseFlow(source: string): PageFlow {
  const flow = readPageFlow(parseJson(source))
  if (!flow) throw new FlowDefinitionError('フローの内容が正しくありません')
  return checkFlow(flow)
}

export const originOf = ({ url }: PageFlow): string => new URL(url).origin

export const stepsOf = ({ url, actions, fields, group }: PageFlow): Step[] => [
  { kind: 'goto', url },
  ...actions,
  ...(fields.length ? [{ kind: 'extract' as const, fields, group }] : []),
]

export const requiredCredentials = (actions: PageAction[]): string[] => [
  ...new Set(actions.flatMap((action) => ('credential' in action ? [action.credential] : []))),
]

export function readablePath(path: string): string {
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return encoded
    }
  })
}

const showAsIs = (text: string) => text

export function describeStep(step: Step, mask = showAsIs, site?: string): string {
  switch (step.kind) {
    case 'goto': {
      const { origin, pathname, search, hash } = new URL(step.url)
      const place = site === undefined || site === origin ? '' : mask(origin)
      // 読める形に直したあとだけで伏せない: 直すと、書かれたままのシークレットと一致しなくなる
      return `${place}${mask(readablePath(mask(pathname + search + hash)))} を開く`
    }
    case 'extract':
      return `${step.group === undefined ? '' : `「${step.group}」に`}${step.fields.map(({ name, list }) => `「${name}」${list ? '（一覧）' : ''}`).join('')}を取得する`
    default:
      return describeAction('text' in step ? { ...step, text: mask(step.text) } : step)
  }
}

export const describeSteps = (flow: PageFlow, mask = showAsIs): string[] =>
  stepsOf(flow).map((step) => describeStep(step, mask, originOf(flow)))
