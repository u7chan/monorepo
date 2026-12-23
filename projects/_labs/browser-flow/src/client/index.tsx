import './ui/base.css'
import './ui/page.css'
import { render } from 'hono/jsx/dom'
import { FlowList } from './flows/flow-list'
import { loadFlows, watchRuns } from './flows/flows-store'

render(
  <main class="page">
    <h1>browser-flow</h1>
    <FlowList />
  </main>,
  document.getElementById('root')!,
)

void loadFlows()
watchRuns()
