/** @jsxImportSource hono/jsx/dom */
import { memo } from 'hono/jsx/dom'
import { type Signal, signal } from 'hono/jsx/signal'
import { componentRuns } from '../component-runs'
import { Markdown } from './markdown'
import type { PaneHandle, Seed } from './pane'

type Message = { id: number; role: Seed['role']; content: Signal<string> }

const messages = signal<Message[]>([])

const toMessage = ({ id, role, text }: Seed): Message => ({ id, role, content: signal(text) })

export const signalPane: PaneHandle = {
  reset: (next) => {
    messages.value = next.map(toMessage)
  },
  add: (added) => {
    messages.value = [...messages.value, ...added.map(toMessage)]
  },
  append: (chunk) => {
    messages.value.at(-1)!.content.value += chunk
  },
}

const AssistantBody = ({ content }: { content: Signal<string> }) => {
  componentRuns.count++
  return <Markdown source={content.value} />
}

const MessageItem = memo(({ message }: { message: Message }) => {
  componentRuns.count++
  return (
    <li class={message.role}>
      {message.role === 'assistant' ? <AssistantBody content={message.content} /> : message.content}
    </li>
  )
})

export const SignalPane = () => {
  componentRuns.count++
  return (
    <ul>
      {messages.value.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
    </ul>
  )
}
