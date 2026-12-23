import { validator } from 'hono/validator'
import { parseDocument } from 'yaml'
import type { FlowPreview } from '../../shared/types'
import { newId } from '../files'
import {
  describeStep,
  FlowDefinitionError,
  parseFlow,
  requiredCredentials,
  requiredSecrets,
  type Flow,
} from './definition'
import { writeNewFlow } from './edit'

const maxLength = 100_000

export const validateSource = validator('json', (body: { source: string }, c) => {
  const source = body?.source
  if (typeof source !== 'string') return c.json({ error: 'YAML を指定してください' }, 400)
  if (source.length > maxLength) return c.json({ error: 'ファイルが大きすぎます' }, 400)
  return { source }
})

function parseForeignFlow(source: string): Flow {
  const flow = parseFlow(source)
  // 環境変数の名前を書けるままにしない: その値を、YAML に書かれたサイトへ送れてしまう
  if (requiredSecrets(flow).length)
    throw new FlowDefinitionError(
      '環境変数（secret）を使うフローは、画面から取り込めません。フローのフォルダーに直接置いてください',
    )
  return flow
}

export function previewFlow(source: string): FlowPreview {
  const flow = parseForeignFlow(source)
  return {
    name: flow.name,
    description: flow.description,
    origin: flow.baseUrl,
    steps: flow.steps.map((step) => describeStep(step)),
    credentials: requiredCredentials(flow),
  }
}

export async function importFlow(dir: string, source: string): Promise<string> {
  parseForeignFlow(source)
  const id = newId()
  // オブジェクトに直してから書き出さない: 手書きのコメントが消える
  const document = parseDocument(source)
  document.set('id', id)
  const renamed = document.toString()
  parseForeignFlow(renamed)
  await writeNewFlow(dir, id, renamed)
  return id
}

export function attachmentHeader(name: string): string {
  const file = `${name.replace(/[\\/:*?"<>|\p{C}]/gu, '_')}.yaml`
  const encoded = encodeURIComponent(file).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="flow.yaml"; filename*=UTF-8''${encoded}`
}
