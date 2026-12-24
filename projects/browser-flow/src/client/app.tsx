import { CredentialsDialog } from './credentials/credentials-dialog'
import { editorOpen } from './editor/editor-store'
import { FlowEditor } from './editor/flow-editor'
import { TestRunDialog } from './editor/test-run-dialog'
import { FlowList } from './flows/flow-list'
import { errorMessage, flowList } from './flows/flows-store'

export function App() {
  if (!flowList.value && !errorMessage.value) return null
  return (
    <>
      {editorOpen.value ? <FlowEditor /> : <FlowList />}
      {editorOpen.value && <TestRunDialog />}
      <CredentialsDialog />
    </>
  )
}
