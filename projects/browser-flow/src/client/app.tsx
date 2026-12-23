import { CredentialsDialog } from './credentials/credentials-dialog'
import { editorOpen } from './editor/editor-store'
import { FlowEditor } from './editor/flow-editor'
import { FlowList } from './flows/flow-list'

export function App() {
  return (
    <>
      {editorOpen.value ? <FlowEditor /> : <FlowList />}
      <CredentialsDialog />
    </>
  )
}
