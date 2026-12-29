import { render } from 'hono/jsx/dom'
import { signal } from 'hono/jsx/signal'
import { Elapsed } from '../../src/client/ui/elapsed'

const since = signal<number | null>(null)

function Page() {
  return <button>{since.value === null ? '実行' : <Elapsed since={since.value} />}</button>
}

render(<Page />, document.body)
Object.assign(window, {
  show: (value: number | null) => {
    since.value = value
  },
})
