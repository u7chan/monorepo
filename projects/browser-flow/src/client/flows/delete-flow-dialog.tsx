import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import './delete-flow-dialog.css'
import { confirmDeletion, deleting } from './flows-store'

export function DeleteFlowDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const target = deleting.value
  useEffect(() => {
    if (target) dialog.current?.showModal()
    else dialog.current?.close()
  }, [target])
  return (
    <dialog
      ref={dialog}
      class="delete-flow-dialog"
      onClose={() => {
        deleting.value = null
      }}
    >
      <p>
        {target?.kind === 'draft'
          ? `下書き「${target.name}」を削除しますか？`
          : `「${target?.name}」を削除しますか？取得した値、下書き、登録したシークレットも消えます。`}
      </p>
      <div>
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          やめる
        </Button>
        <Button look="danger" onClick={() => void confirmDeletion()}>
          削除
        </Button>
      </div>
    </dialog>
  )
}
