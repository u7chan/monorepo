import './ui/base.css'
import './ui/page.css'
import './ui/button.css'
import './ui/field.css'
import { render } from 'hono/jsx/dom'
import { App } from './app'
import { AuthGate } from './auth/auth-gate'
import { checkSession } from './auth/auth-store'
import { loadFlows, watchRuns } from './flows/flows-store'

render(
  <AuthGate>
    <App />
  </AuthGate>,
  document.getElementById('root')!,
)

void checkSession().then((signedIn) => {
  if (!signedIn) return
  void loadFlows()
  watchRuns()
})
