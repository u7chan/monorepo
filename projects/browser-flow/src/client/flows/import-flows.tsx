import { useEffect, useRef } from 'hono/jsx/dom'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { ImportIcon } from '../ui/icons'
import './import-flows.css'
import {
  chooseFiles,
  closeImport,
  confirmImport,
  importing,
  readyItems,
  sendingImport,
  type ImportItem,
} from './import-store'

export function ImportButton() {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button look="outline" onClick={() => input.current?.click()}>
        <ImportIcon />
        取り込む
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept=".json,application/json"
        onChange={(event: Event) => {
          const { files } = event.currentTarget as HTMLInputElement
          void chooseFiles([...(files ?? [])])
          // 選んだままにしない: 直した同じファイルを選び直しても、change が起きない
          if (input.current) input.current.value = ''
        }}
      />
    </>
  )
}

function Item({ item: { file, preview, error } }: { item: ImportItem }) {
  return (
    <li>
      <small>{file}</small>
      {preview && (
        <>
          <h3>{preview.name}</h3>
          {preview.description && <p>{preview.description}</p>}
          <p>
            サイト: <b>{preview.origin}</b>
          </p>
          <ol>
            {preview.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
          {preview.retriesAfter !== null && (
            <p>
              <b>失敗したときに、自動でやり直すフローです。</b>手順 {preview.retriesAfter}{' '}
              までのログインを済ませた状態で始めて失敗すると、そのあとの「押す」や「入力する」も、もう一度行います
            </p>
          )}
          {preview.credentials.length > 0 && (
            <p>追加したあとに、シークレットの登録が必要です: {preview.credentials.join('、')}</p>
          )}
        </>
      )}
      {error && <Alert>{error}</Alert>}
    </li>
  )
}

export function ImportDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const isOpen = importing.value !== null
  useEffect(() => {
    if (isOpen) dialog.current?.showModal()
    else dialog.current?.close()
  }, [isOpen])
  const count = readyItems().length
  return (
    <dialog ref={dialog} class="import-flows" aria-labelledby="import-title" onClose={closeImport}>
      <h2 id="import-title">フローを取り込む</h2>
      <p>実行すると、下の手順を実際に操作します。サイトと手順を確かめてから追加してください。</p>
      <ul>
        {importing.value?.map((item, index) => (
          <Item key={`${index}-${item.file}`} item={item} />
        ))}
      </ul>
      <div class="buttons">
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          やめる
        </Button>
        <Button disabled={!count || sendingImport.value} onClick={() => void confirmImport()}>
          {count > 1 ? `${count} 件を追加` : '追加'}
        </Button>
      </div>
    </dialog>
  )
}
