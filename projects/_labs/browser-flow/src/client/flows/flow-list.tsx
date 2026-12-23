import { Alert } from '../ui/alert'
import { FlowItem } from './flow-item'
import './flow-list.css'
import { errorMessage, flowList } from './flows-store'

export function FlowList() {
  const list = flowList.value
  return (
    <div class="flow-list">
      {errorMessage.value && <Alert>{errorMessage.value}</Alert>}
      {list?.problems.map(({ file, message }) => (
        <Alert key={file}>
          {file}: {message}
        </Alert>
      ))}
      {list?.flows.map((flow) => (
        <FlowItem key={flow.id} flow={flow} />
      ))}
      {list && !list.flows.length && !list.problems.length && (
        <p class="empty">フローがありません。README の手順で YAML を置いてください</p>
      )}
    </div>
  )
}
