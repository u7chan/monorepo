import type { Child } from 'hono/jsx'
import { render } from 'hono/jsx/dom'
import { Bench } from './bench/bench'
import { Chat } from './chat/chat'
import { Counter } from './counter'
import { startLiveReload } from './live-reload'

startLiveReload()

const mount = (id: string, node: Child) => {
  const element = document.getElementById(id)
  if (element) render(node, element)
}

mount('root', <Counter />)
mount('bench', <Bench />)
mount('chat', <Chat />)
