import './ui/base.css'
import './ui/page.css'
import './ui/button.css'
import './ui/dialog.css'
import './ui/field.css'
import { render } from 'hono/jsx/dom'
import { App } from './app'
import { AuthGate } from './auth/auth-gate'
import { checkSession } from './auth/auth-store'
import { syncEditorUrl } from './editor/editor-url'
import { loadFlows, watchRuns } from './flows/flows-store'

render(
  <AuthGate>
    <App />
  </AuthGate>,
  document.getElementById('root')!,
)

void checkSession().then(async (signedIn) => {
  if (!signedIn) return
  await loadFlows()
  syncEditorUrl()
  watchRuns()
})
