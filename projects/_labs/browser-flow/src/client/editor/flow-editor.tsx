import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  actions,
  actionsChanged,
  address,
  closeEditor,
  editingFlow,
  editorError,
  flowName,
  losesResult,
  openingPage,
  openPage,
  page,
  picks,
  saveFlow,
  saveProblem,
  savingFlow,
} from './editor-store'
import './flow-editor.css'
import { PageActions } from './page-actions'
import { PagePhoto } from './page-photo'
import { PickedValues } from './picked-values'

export function FlowEditor() {
  const editing = editingFlow.value !== null
  const urlInput = useInitialFocus(!editing)
  const problem = saveProblem()
  return (
    <main class="page wide flow-editor">
      <header>
        <h1>{editing ? 'フローを編集' : 'フローを追加'}</h1>
        <Button look="quiet" onClick={closeEditor}>
          一覧に戻る
        </Button>
      </header>
      <form
        noValidate
        onSubmit={(event: Event) => {
          event.preventDefault()
          void openPage()
        }}
      >
        <label for="url">ページの URL</label>
        <div class="address">
          <input
            id="url"
            type="url"
            class="field"
            placeholder="https://"
            ref={urlInput}
            value={address.value}
            onInput={(event: Event) => {
              address.value = (event.currentTarget as HTMLInputElement).value
            }}
          />
          <Button
            type="submit"
            look={editing || page.value ? 'outline' : 'primary'}
            disabled={openingPage.value}
          >
            開く
          </Button>
        </div>
        {editing && !page.value && (
          <p class="hint">写真から値や操作を選ぶときは、「開く」を押してください</p>
        )}
      </form>
      {editorError.value && <Alert>{editorError.value}</Alert>}
      {openingPage.value && !page.value && <p role="status">ページを開いています</p>}
      {(editing || page.value || actions.value.length > 0 || picks.value.length > 0) && (
        <form
          class="flow"
          data-has-photo={String(page.value !== null)}
          onSubmit={(event: Event) => {
            event.preventDefault()
            void saveFlow()
          }}
        >
          {page.value && <PagePhoto page={page.value} />}
          <div class="settings">
            {(actions.value.length > 0 || actionsChanged()) && <PageActions />}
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
              <span role="status">
                {problem || (losesResult() && '保存すると、前回の結果は消えます')}
              </span>
              <Button
                type="submit"
                disabled={savingFlow.value || openingPage.value || problem !== ''}
              >
                保存
              </Button>
            </footer>
          </div>
        </form>
      )}
    </main>
  )
}
