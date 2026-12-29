import { signal } from 'hono/jsx/signal'
import { pathOf } from '../../shared/fields'
import type { Values } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { checking } from './check-store'
import { editedFlow } from './flow-content'
import { editorId, savingFlow } from './steps-store'
import { saveProblem } from './editor-store'

export type TestRun =
  | { state: 'running'; since: number }
  | { state: 'succeeded'; values: Values; ms: number }
  | { state: 'failed'; error: string }

export const testRun = signal<TestRun | null>(null)

let latest = 0
let stopping = new AbortController()

export const canTest = () => !saveProblem() && !checking.value && !savingFlow.value

export function closeTest() {
  latest++
  stopping.abort()
  testRun.value = null
}

export async function startTest() {
  if (!canTest() || testRun.value?.state === 'running') return
  const current = ++latest
  const { signal } = (stopping = new AbortController())
  const finish = (result: TestRun | null) => {
    if (current === latest) testRun.value = result
  }
  testRun.value = { state: 'running', since: Date.now() }
  try {
    const response = await api['test-runs'].$post(
      { json: { id: editorId.value ?? '', flow: editedFlow() } },
      { init: { signal } },
    )
    if (isSignedOut(response)) {
      finish(null)
      return
    }
    const result = await response.json()
    finish(
      'error' in result
        ? { state: 'failed', error: result.error }
        : { state: 'succeeded', ...result },
    )
  } catch {
    finish({ state: 'failed', error: '実行できませんでした' })
  }
}

export type ListSummary = {
  name: string
  count: number
  missing: { name: string; count: number }[]
}

const isMissing = (value: unknown) =>
  value === null || value === '' || (Array.isArray(value) && !value.length)

export function summarizeLists(values: Values, parents: string[] = []): ListSummary[] {
  return Object.entries(values).flatMap(([name, rows]) => {
    if (typeof rows === 'string') return []
    if (!Array.isArray(rows)) return summarizeLists(rows, [...parents, name])
    const missing = new Map<string, number>()
    for (const row of rows) {
      const cells =
        row !== null && typeof row === 'object' && !Array.isArray(row) ? row : { '': row }
      for (const [key, value] of Object.entries(cells))
        if (isMissing(value)) missing.set(key, (missing.get(key) ?? 0) + 1)
    }
    return [
      {
        name: pathOf([...parents, name]),
        count: rows.length,
        missing: [...missing].map(([name, count]) => ({ name, count })),
      },
    ]
  })
}
