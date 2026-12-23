import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import './delete-flow-dialog.css'
import { deleteFlow, deletingFlow } from './flows-store'

export function DeleteFlowDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const flow = deletingFlow.value
  useEffect(() => {
    if (flow) dialog.current?.showModal()
    else dialog.current?.close()
  }, [flow])
  return (
    <dialog
      ref={dialog}
      class="delete-flow-dialog"
      onClose={() => {
        deletingFlow.value = null
      }}
    >
      <p>「{flow?.name}」を削除しますか？取得した値も消えます。</p>
      <div>
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          やめる
        </Button>
        <Button look="danger" onClick={() => flow && void deleteFlow(flow.id)}>
          削除
        </Button>
      </div>
    </dialog>
  )
}
