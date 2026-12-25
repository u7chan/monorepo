import { validator } from 'hono/validator'
import type { FlowPreview } from '../../shared/types'
import { describeStep, originOf, parseFlow, requiredCredentials, stepsOf } from './definition'

const maxLength = 100_000

export const validateSource = validator('json', (body: { source: string }, c) => {
  const source = body?.source
  if (typeof source !== 'string') return c.json({ error: 'ファイルを指定してください' }, 400)
  if (source.length > maxLength) return c.json({ error: 'ファイルが大きすぎます' }, 400)
  return { source }
})

export function previewFlow(source: string): FlowPreview {
  const flow = parseFlow(source)
  return {
    name: flow.name,
    description: flow.description,
    origin: originOf(flow),
    steps: stepsOf(flow).map((step) => describeStep(step)),
    credentials: requiredCredentials(flow.actions),
  }
}

export function attachmentHeader(name: string): string {
  const file = `${name.replace(/[\\/:*?"<>|\p{C}]/gu, '_')}.json`
  const encoded = encodeURIComponent(file).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="flow.json"; filename*=UTF-8''${encoded}`
}
