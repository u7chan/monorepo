import './ui/base.css'
import './ui/page.css'
import './ui/button.css'
import { render } from 'hono/jsx/dom'
import { AuthGate } from './auth/auth-gate'
import { checkSession } from './auth/auth-store'
import { FlowList } from './flows/flow-list'
import { loadFlows, watchRuns } from './flows/flows-store'

render(
  <AuthGate>
    <main class="page">
      <h1>browser-flow</h1>
      <FlowList />
    </main>
  </AuthGate>,
  document.getElementById('root')!,
)

void checkSession().then((signedIn) => {
  if (!signedIn) return
  void loadFlows()
  watchRuns()
})
