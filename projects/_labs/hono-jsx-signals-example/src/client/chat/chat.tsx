/** @jsxImportSource hono/jsx/dom */
import { memo } from 'hono/jsx/dom'
import { type Signal, signal } from 'hono/jsx/signal'
import { Markdown } from './markdown'
import './chat.css'

type Message = { id: number; role: 'user' | 'assistant'; content: Signal<string> }

const messages = signal<Message[]>([])
const receiving = signal(false)

let nextId = 0
// crypto.randomUUID にしない: HTTPS でも localhost でもない開き方では使えない
const createMessage = (role: Message['role'], text: string): Message => ({
  id: nextId++,
  role,
  content: signal(text),
})

const receive = async (content: Signal<string>) => {
  const response = await fetch('/api/reply')
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) content.value += chunk.value
}

const send = async (text: string) => {
  const reply = createMessage('assistant', '')
  messages.value = [...messages.value, createMessage('user', text), reply]
  receiving.value = true
  try {
    await receive(reply.content)
  } catch {
    reply.content.value += '\n\n> 受信に失敗しました。'
  } finally {
    receiving.value = false
  }
}

const submit = (event: Event) => {
  event.preventDefault()
  const input = (event.target as HTMLFormElement).elements.namedItem('message') as HTMLInputElement
  const text = input.value.trim()
  if (!text || receiving.value) return
  input.value = ''
  send(text)
}

const AssistantBody = ({ content }: { content: Signal<string> }) => <Markdown source={content.value} />

const MessageItem = memo(({ message }: { message: Message }) => (
  <li class={message.role}>
    {message.role === 'assistant' ? <AssistantBody content={message.content} /> : message.content}
  </li>
))

const MessageList = () => (
  <div class="log">
    <ul>
      {messages.value.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
    </ul>
  </div>
)

export const Chat = () => (
  <>
    <h1>ストリーム表示</h1>
    <p>何を送っても、固定の Markdown が少しずつ返ります（LLM は呼びません）。</p>
    <MessageList />
    <form onSubmit={submit}>
      <input name="message" aria-label="メッセージ" placeholder="メッセージ" autocomplete="off" />
      <button type="submit" disabled={receiving}>
        送信
      </button>
    </form>
  </>
)
