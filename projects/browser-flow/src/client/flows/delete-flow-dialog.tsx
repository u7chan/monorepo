import { Button } from '../ui/button'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { confirmDeletion, deleting } from './flows-store'

export function DeleteFlowDialog() {
  const target = deleting.value
  return (
    <ConfirmDialog
      isOpen={target !== null}
      message={
        target?.kind === 'draft'
          ? `下書き「${target.name}」を削除しますか？`
          : `「${target?.name}」を削除しますか？取得した値、下書き、登録したシークレットも消えます。`
      }
      onClose={() => {
        deleting.value = null
      }}
    >
      <Button look="danger" onClick={() => void confirmDeletion()}>
        削除
      </Button>
    </ConfirmDialog>
  )
}
