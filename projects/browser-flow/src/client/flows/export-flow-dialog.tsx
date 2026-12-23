import { ConfirmDialog } from '../ui/confirm-dialog'
import { exporting } from './flows-store'

export function ExportFlowDialog() {
  const target = exporting.value
  const close = () => {
    exporting.value = null
  }
  return (
    <ConfirmDialog
      isOpen={target !== null}
      message={`「${target?.name}」を YAML に書き出します。シークレットの値は含みません。URL と、入力する文字はそのまま入るので、人に渡す前に確かめてください。`}
      onClose={close}
    >
      {/* すぐに閉じない: ブラウザーが読み取る前に、リンク先のフローがなくなる */}
      <a
        class="button"
        href={`/api/flows/${target?.id}/export`}
        download=""
        onClick={() => setTimeout(close)}
      >
        書き出す
      </a>
    </ConfirmDialog>
  )
}
