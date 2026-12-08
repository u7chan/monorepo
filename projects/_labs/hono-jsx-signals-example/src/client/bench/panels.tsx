/** @jsxImportSource hono/jsx/dom */
import { useState } from 'hono/jsx'
import { memo } from 'hono/jsx/dom'
import { signal } from 'hono/jsx/signal'
import { componentRuns } from '../component-runs'

export type ChatHandle = {
  append: (token: string) => void
  reset: () => void
}

type ChatProps = {
  history: string[]
  handle: ChatHandle
}

const Message = ({ text }: { text: string }) => {
  componentRuns.count++
  return <li>{text}</li>
}

const MemoMessage = memo(Message)

export const UseStateChat = ({ history, handle, memoized }: ChatProps & { memoized: boolean }) => {
  componentRuns.count++
  const [reply, setReply] = useState('')
  handle.append = (token) => setReply((current) => current + token)
  handle.reset = () => setReply('')
  const Item = memoized ? MemoMessage : Message

  return (
    <ul>
      <li>{reply}</li>
      {history.map((text) => (
        <Item key={text} text={text} />
      ))}
    </ul>
  )
}

export const SignalChat = ({ history, handle }: ChatProps) => {
  componentRuns.count++
  const reply = signal('')
  handle.append = (token) => {
    reply.value += token
  }
  handle.reset = () => {
    reply.value = ''
  }

  return (
    <ul>
      <li>{reply}</li>
      {history.map((text) => (
        <Message key={text} text={text} />
      ))}
    </ul>
  )
}
