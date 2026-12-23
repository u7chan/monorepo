import type { Draft } from '../../shared/types'
import { openEditor } from '../editor/editor-store'
import { Button } from '../ui/button'
import { formatDateTime } from '../ui/date-time'
import { PencilIcon } from '../ui/icons'
import './draft-item.css'
import { deleting, editableFlow } from './flows-store'

export function DraftItem({ draft }: { draft: Draft }) {
  const flow = editableFlow(draft.id)
  const name = draft.name.trim() || draft.url
  return (
    <section class="draft-item">
      <div>
        <h2>{name}</h2>
        <p>
          <b>下書き</b> {flow && `「${flow.name}」の変更・`}
          {formatDateTime(draft.savedAt)} に一時保存
        </p>
      </div>
      <div class="manage">
        <Button look="outline" onClick={() => openEditor(flow, draft)}>
          <PencilIcon />
          続きを編集
        </Button>
        <Button
          look="quiet"
          onClick={() => {
            deleting.value = { kind: 'draft', id: draft.id, name, version: draft.savedAt }
          }}
        >
          削除
        </Button>
      </div>
    </section>
  )
}
