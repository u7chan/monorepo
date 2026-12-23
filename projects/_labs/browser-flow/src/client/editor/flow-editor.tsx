import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  closeEditor,
  editorError,
  flowName,
  openingPage,
  openPage,
  page,
  picks,
  saveFlow,
  saveProblem,
  savingFlow,
} from './editor-store'
import './flow-editor.css'
import { PagePhoto } from './page-photo'
import { PickedValues } from './picked-values'

export function FlowEditor() {
  const urlInput = useInitialFocus()
  return (
    <main class="page wide flow-editor">
      <header>
        <h1>フローを追加</h1>
        <Button look="quiet" onClick={closeEditor}>
          一覧に戻る
        </Button>
      </header>
      <form
        noValidate
        onSubmit={(event: Event) => {
          event.preventDefault()
          const form = new FormData(event.currentTarget as HTMLFormElement)
          void openPage(String(form.get('url')).trim())
        }}
      >
        <label for="url">ページの URL</label>
        <div class="address">
          <input
            id="url"
            name="url"
            type="url"
            class="field"
            placeholder="https://"
            ref={urlInput}
          />
          <Button type="submit" disabled={openingPage.value}>
            開く
          </Button>
        </div>
      </form>
      {editorError.value && <Alert>{editorError.value}</Alert>}
      {openingPage.value && <p role="status">ページを開いています</p>}
      {page.value && (
        <form
          onSubmit={(event: Event) => {
            event.preventDefault()
            void saveFlow()
          }}
        >
          <PagePhoto page={page.value} />
          {picks.value.length > 0 && <PickedValues />}
          <label for="flow-name">フローの名前</label>
          <input
            id="flow-name"
            class="field"
            value={flowName.value}
            onInput={(event: Event) => {
              flowName.value = (event.currentTarget as HTMLInputElement).value
            }}
          />
          <footer>
            <span role="status">{saveProblem()}</span>
            <Button type="submit" disabled={savingFlow.value || saveProblem() !== ''}>
              保存
            </Button>
          </footer>
        </form>
      )}
    </main>
  )
}
