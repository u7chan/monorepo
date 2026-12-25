/** @jsxImportSource hono/jsx/dom */
import { useState } from 'hono/jsx'
import { memo } from 'hono/jsx/dom'
import { componentRuns } from '../component-runs'
import { Markdown } from './markdown'
import type { PaneHandle, Seed } from './pane'

export const statePane: PaneHandle = { reset: () => {}, add: () => {}, append: () => {} }

const MessageItem = ({ message }: { message: Seed }) => {
  componentRuns.count++
  return <li class={message.role}>{message.role === 'assistant' ? <Markdown source={message.text} /> : message.text}</li>
}

const MemoMessageItem = memo(MessageItem)

export const StatePane = ({ memoized }: { memoized: boolean }) => {
  componentRuns.count++
  const [messages, setMessages] = useState<Seed[]>([])
  statePane.reset = (next) => setMessages(next)
  statePane.add = (added) => setMessages((current) => [...current, ...added])
  statePane.append = (chunk) =>
    setMessages((current) => {
      const last = current.at(-1)!
      return [...current.slice(0, -1), { ...last, text: last.text + chunk }]
    })
  const Item = memoized ? MemoMessageItem : MessageItem

  return (
    <ul>
      {messages.map((message) => (
        <Item key={message.id} message={message} />
      ))}
    </ul>
  )
}
