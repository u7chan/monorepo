import { openEditor } from '../editor/editor-store'
import { ShotsDialog } from '../runs/shots-dialog'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { PlusIcon } from '../ui/icons'
import { DeleteFlowDialog } from './delete-flow-dialog'
import { DraftItem } from './draft-item'
import { FlowItem } from './flow-item'
import './flow-list.css'
import { errorMessage, flowList, openProblem } from './flows-store'

export function FlowList() {
  const list = flowList.value
  return (
    <main class="page">
      <header>
        <h1>browser-flow</h1>
        <span class="add-flow">
          <Button look="outline" onClick={() => openEditor()}>
            <PlusIcon />
            追加
          </Button>
        </span>
      </header>
      <div class="flow-list">
        {errorMessage.value && <Alert>{errorMessage.value}</Alert>}
        {openProblem.value && <Alert>{openProblem.value}</Alert>}
        {list?.problems.map(({ file, message }) => (
          <Alert key={file}>
            {file}: {message}
          </Alert>
        ))}
        {list?.drafts.map((draft) => (
          <DraftItem key={`draft-${draft.id}`} draft={draft} />
        ))}
        {list?.flows.map((flow) => (
          <FlowItem key={flow.id} flow={flow} />
        ))}
        {list && !list.flows.length && !list.drafts.length && !list.problems.length && (
          <p class="empty">フローがありません。PC の画面の「追加」から作れます</p>
        )}
      </div>
      <DeleteFlowDialog />
      <ShotsDialog />
    </main>
  )
}
