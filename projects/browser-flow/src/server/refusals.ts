import type { Context } from 'hono'
import { CredentialError } from './credentials/secret-key'
import { DraftConflictError } from './drafts'
import { FlowDefinitionError } from './flows/definition'
import { FlowStorageError } from './flows/edit'
import { TokenConflictError } from './mcp/token'
import { RunRefusedError } from './service'

const conflicts = [CredentialError, DraftConflictError, TokenConflictError, RunRefusedError]

// app.onError にまとめない: 画面側の型から、エラーの形が消える
export function refuse(c: Context, error: unknown) {
  if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
  if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
  if (error instanceof Error && conflicts.some((conflict) => error instanceof conflict))
    return c.json({ error: error.message }, 409)
  throw error
}
