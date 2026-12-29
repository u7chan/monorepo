import { validator } from 'hono/validator'
import type { FlowPreview } from '../../shared/types'
import { jsonFileName } from '../../shared/file-name'
import { describeSteps, originOf, parseFlow, requiredCredentials } from './definition'

const maxLength = 100_000

export const validateSource = validator('json', (body: { source: string }, c) => {
  const source = body?.source
  if (typeof source !== 'string') return c.json({ error: 'ファイルを指定してください' }, 400)
  if (source.length > maxLength) return c.json({ error: 'ファイルが大きすぎます' }, 400)
  return { source }
})

export function previewFlow(source: string): FlowPreview {
  const flow = parseFlow(source)
  const retrying = flow.actions.findIndex(
    (action) => action.kind === 'click' && action.retriesLogin,
  )
  return {
    name: flow.name,
    description: flow.description,
    origin: originOf(flow),
    steps: describeSteps(flow),
    retriesAfter: retrying < 0 ? null : retrying + 2,
    credentials: requiredCredentials(flow.actions),
  }
}

export function attachmentHeader(name: string): string {
  const encoded = encodeURIComponent(jsonFileName(name)).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="flow.json"; filename*=UTF-8''${encoded}`
}
