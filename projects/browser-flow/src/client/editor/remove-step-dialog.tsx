import { Button } from '../ui/button'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { checking } from './check-store'
import { confirmRemoval, removing } from './step-edits-store'
import { steps, stepTitles } from './steps-store'

function message(): string {
  const isLast = removing.value === 'take'
  const index = isLast
    ? steps.value.length
    : steps.value.findIndex(({ id }) => id === removing.value)
  const kind = isLast ? 'extract' : steps.value[index]?.kind
  if (!kind) return ''
  return [
    `手順 ${index + 2}「${stepTitles[kind]}」を外しますか？`,
    kind === 'extract'
      ? 'ここで選んだ値も消えます。'
      : 'このあとの手順は、確かめ直しが必要になります。',
    checking.value && !isLast ? '実行中の確認は中止します。' : '',
  ].join('')
}

export function RemoveStepDialog() {
  return (
    <ConfirmDialog
      isOpen={removing.value !== null}
      message={message()}
      onClose={() => {
        removing.value = null
      }}
    >
      <Button look="danger" onClick={confirmRemoval}>
        外す
      </Button>
    </ConfirmDialog>
  )
}
