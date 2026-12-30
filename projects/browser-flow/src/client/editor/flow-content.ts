import { signal } from 'hono/jsx/signal'
import { keysOf, pathOf, repeatedKeys, toCell, trimTake } from '../../shared/fields'
import { operationsOf } from '../../shared/login'
import { isPageUrl, normalizePageUrl } from '../../shared/page-url'
import type { DraftContent, FlowSummary, PageAction, PageField, PageFlow } from '../../shared/types'
import { originOf, registeredNames } from '../credentials/credentials-store'
import {
  type Pick,
  type Step,
  editorId,
  address,
  steps,
  lastPicks,
  lastGroup,
  takingIndex,
  picks,
  group,
  isMidway,
  takesMidway,
} from './steps-store'

export const flowName = signal('')
export const flowDescription = signal('')
export const keepsShots = signal(true)
export const editingFlow = signal<FlowSummary | null>(null)

export const credentialNames = () => registeredNames(editorId.value, originOf(address.value))

export function missingInOperation(step: Step): string {
  if (step.kind === 'extract') return ''
  if (step.kind === 'goto') {
    if (!step.text.trim()) return 'URL を入力'
    return isPageUrl(step.text.trim()) ? '' : 'URL を直す'
  }
  if (!step.target) return '場所を選ぶ'
  if (step.kind === 'click') return ''
  if (step.credential === null) return step.text.trim() ? '' : '文字を入力'
  if (!step.credential) return 'シークレットを選ぶ'
  return credentialNames().includes(step.credential) ? '' : 'シークレットを登録'
}

export const missingInStep = (step: Step) =>
  isMidway(step) ? missingInTake(step) : missingInOperation(step)

export function toAction(step: Step): PageAction[] {
  const { kind, target, text, credential, endsLogin, retriesLogin, picks, group } = step
  if (kind === 'extract') return [{ kind, ...trimPicks({ picks, group }) }]
  if (kind === 'goto') return [{ kind, url: normalizePageUrl(text.trim()) }]
  if (!target) return []
  if (kind === 'click')
    return [
      {
        kind,
        target,
        ...(endsLogin && { endsLogin }),
        ...(retriesLogin && { retriesLogin }),
      },
    ]
  return [credential === null ? { kind, target, text } : { kind, target, credential }]
}

const toField = ({ name, css, list }: Pick): PageField => ({
  name,
  css,
  ...(list && { list: { ...list, cells: list.cells.map(toCell) } }),
})

const trimPicks = ({ picks, group }: Take) =>
  trimTake({ fields: picks, group: picks.length ? group : undefined })

export function editedFlow(): PageFlow {
  return {
    url: normalizePageUrl(address.value.trim()),
    name: flowName.value.trim(),
    description: flowDescription.value.trim(),
    actions: steps.value.flatMap(toAction),
    ...trimPicks(lastTake()),
    screenshots: keepsShots.value,
  }
}

export const draftContent = (): DraftContent => ({
  url: address.value,
  name: flowName.value,
  description: flowDescription.value,
  steps: steps.value.map(({ id: _, picks, ...step }) => ({
    ...step,
    ...(step.kind === 'extract' && { fields: picks.map(toField) }),
  })),
  fields: lastPicks.value.map(toField),
  group: lastGroup.value,
  screenshots: keepsShots.value,
})

export const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function placesByPage({ actions, fields, group }: PageFlow) {
  let page = 0
  const last: PageAction = { kind: 'extract', fields, group }
  return [...actions, last].flatMap((action) => {
    if (action.kind === 'extract')
      return action.fields.flatMap(({ name, css, list }) =>
        (list?.cells.length ? list.cells : [null]).map((cell) => ({
          name,
          group: action.group,
          css: JSON.stringify([css, cell?.css]),
          page,
        })),
      )
    page++
    return []
  })
}

type Place = ReturnType<typeof placesByPage>[number]

function readsOtherPage(edited: PageFlow, saved: PageFlow): boolean {
  const before = placesByPage(saved)
  const after = placesByPage(edited)
  return after.some((place) => {
    const isHere = ({ css, page }: Place) => css === place.css && page === place.page
    const known = before.filter(({ css }) => css === place.css)
    if (known.every(isHere)) return false
    const named = known.filter(({ name, group }) => name === place.name && group === place.group)
    // 名前だけで比べない: 動かしたあとに名前を変えると、別のページを読むことに気づけない
    const isAdded = after.filter(isHere).length > known.filter(isHere).length
    return isAdded || (named.length > 0 && !named.some(isHere))
  })
}

export function keepsSavedSteps(): boolean {
  const saved = editingFlow.value?.definition
  const edited = editedFlow()
  const { url, actions } = edited
  const pageChanges = (all: PageAction[]) =>
    operationsOf(all).filter(({ kind }) => kind !== 'extract')
  return (
    !!saved &&
    actions.length === steps.value.length &&
    isSame([url, pageChanges(actions)], [saved.url, pageChanges(saved.actions)]) &&
    !readsOtherPage(edited, saved)
  )
}

type Take = { picks: Pick[]; group?: string }

export const lastTake = (): Take => ({ picks: lastPicks.value, group: lastGroup.value })

export const allTakes = (): Take[] => [...steps.value.filter(isMidway), lastTake()]

function repeatedIn(take: Take): string[][] {
  const own = trimPicks(take)
  const ids = [...keysOf(own), [own.group]].map((key) => JSON.stringify(key))
  return repeatedKeys(allTakes().map(trimPicks)).filter(
    (key) => !key.includes('') && ids.includes(JSON.stringify(key)),
  )
}

export const repeatedNames = () =>
  repeatedIn({ picks: picks.value, group: group.value }).map(pathOf)

export function sameGroupSteps(): number[] {
  const name = group.value?.trim()
  const current = takingIndex() < 0 ? steps.value.length : takingIndex()
  if (!name) return []
  return [...steps.value, lastTake()].flatMap((take, index) =>
    index !== current && take.picks.length && take.group?.trim() === name ? [index + 2] : [],
  )
}

export function missingInTake({ picks, group }: Take): string {
  const names = picks.map(({ name }) => name.trim())
  if (!names.length) return picks === lastPicks.value && takesMidway() ? '' : '値を選ぶ'
  if (names.includes('')) return '名前を付ける'
  if (group !== undefined && !group.trim()) return 'キーを付ける'
  if (repeatedIn({ picks, group }).length) return '名前が重複'
  const lists = picks.flatMap(({ list }) => list ?? [])
  const cellNames = lists.map(({ cells }) => cells.map(({ name }) => name.trim()))
  if (cellNames.some((names) => !names.length)) return '項目を選ぶ'
  if (lists.some(({ plain }, at) => !plain && cellNames[at]!.includes('')))
    return '項目に名前を付ける'
  return cellNames.some((names) => new Set(names).size < names.length) ? '項目の名前が重複' : ''
}
