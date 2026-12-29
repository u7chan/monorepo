import { openEditor } from '../editor/editor-store'
import { McpButton, McpDialog } from '../mcp/mcp-dialog'
import { ShotsDialog } from '../runs/shots-dialog'
import { Alert } from '../ui/alert'
import { Brand } from '../ui/brand'
import { Button } from '../ui/button'
import { PlusIcon } from '../ui/icons'
import { DeleteFlowDialog } from './delete-flow-dialog'
import { DraftItem } from './draft-item'
import { ExportFlowDialog } from './export-flow-dialog'
import { FlowItem } from './flow-item'
import './flow-list.css'
import { errorMessage, flowList, moveNotice, openProblem, shownFlows } from './flows-store'
import { ImportButton, ImportDialog } from './import-flows'

export function FlowList() {
  const list = flowList.value
  const flows = shownFlows()
  return (
    <main class="page">
      <header>
        <Brand />
        <div class="add-flow">
          <McpButton />
          <ImportButton />
          <span class="create">
            <Button onClick={() => openEditor()}>
              <PlusIcon />
              追加
            </Button>
          </span>
        </div>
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
        {flows.map((flow, at) => (
          <FlowItem key={flow.id} flow={flow} at={at} count={flows.length} />
        ))}
        {list && !list.flows.length && !list.drafts.length && !list.problems.length && (
          <p class="empty">
            フローがありません。PC の画面の「追加」で作るか、「取り込む」でファイルを読み込めます
          </p>
        )}
      </div>
      <p class="move-notice" role="status">
        {moveNotice.value}
      </p>
      <DeleteFlowDialog />
      <ExportFlowDialog />
      <ImportDialog />
      <McpDialog />
      <ShotsDialog />
    </main>
  )
}
