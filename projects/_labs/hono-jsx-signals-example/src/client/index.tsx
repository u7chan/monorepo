import { render } from 'hono/jsx/dom'
import { Counter } from './counter'
import { startLiveReload } from './live-reload'

startLiveReload()

const root = document.getElementById('root')
if (root) render(<Counter />, root)
