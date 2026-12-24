import { useEffect, useRef } from 'hono/jsx/dom'
import { flowList } from '../flows/flows-store'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { CopyBlock } from '../ui/copy-block'
import { formatDateTime } from '../ui/date-time'
import './mcp-dialog.css'
import {
  closeMcp,
  confirmingToken,
  issueToken,
  mcpError,
  mcpOpen,
  mcpUrl,
  newToken,
  openMcp,
  revokeToken,
  sendingToken,
} from './mcp-store'

export function McpButton() {
  return (
    <Button look="outline" onClick={openMcp}>
      MCP
    </Button>
  )
}

function Confirmation() {
  const isRevoking = confirmingToken.value === 'revoke'
  return (
    <>
      <p>今のトークンを使っている Agent は、つながらなくなります。</p>
      <div class="buttons">
        <Button
          look="quiet"
          onClick={() => {
            confirmingToken.value = null
          }}
        >
          やめる
        </Button>
        <Button look="danger" onClick={() => void (isRevoking ? revokeToken() : issueToken())}>
          {isRevoking ? '失効する' : '発行し直す'}
        </Button>
      </div>
    </>
  )
}

function TokenButtons({ isIssued }: { isIssued: boolean }) {
  const busy = sendingToken.value
  if (!isIssued)
    return (
      <div class="buttons">
        <Button disabled={busy} onClick={() => void issueToken()}>
          トークンを発行
        </Button>
      </div>
    )
  return (
    <div class="buttons">
      <Button
        look="quiet"
        disabled={busy}
        onClick={() => {
          confirmingToken.value = 'revoke'
        }}
      >
        失効
      </Button>
      <Button
        look="outline"
        disabled={busy}
        onClick={() => {
          confirmingToken.value = 'reissue'
        }}
      >
        発行し直す
      </Button>
    </div>
  )
}

export function McpDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const isOpen = mcpOpen.value
  useEffect(() => {
    if (isOpen) dialog.current?.showModal()
    else dialog.current?.close()
  }, [isOpen])
  const issuedAt = flowList.value?.mcpTokenIssuedAt ?? null
  return (
    <dialog ref={dialog} class="mcp-dialog" aria-labelledby="mcp-title" onClose={closeMcp}>
      <h2 id="mcp-title">MCP</h2>
      <p>
        「Agent に許可」を付けたフローを、AI の Agent から実行できます。取得した値は AI に渡ります。
      </p>
      {mcpError.value && <Alert>{mcpError.value}</Alert>}
      <CopyBlock title="URL" text={mcpUrl()} />
      {newToken.value ? (
        <>
          <CopyBlock title="トークン" text={newToken.value} />
          <p>
            閉じると、もう見られません。Authorization ヘッダーに「Bearer トークン」の形で付けます。
          </p>
        </>
      ) : (
        <p>
          {issuedAt
            ? `トークンは ${formatDateTime(issuedAt)} に発行済みです。`
            : 'つなぐには、トークンが必要です。'}
        </p>
      )}
      {confirmingToken.value ? <Confirmation /> : <TokenButtons isIssued={issuedAt !== null} />}
      <div class="close">
        <Button look="outline" onClick={() => dialog.current?.close()}>
          閉じる
        </Button>
      </div>
    </dialog>
  )
}
