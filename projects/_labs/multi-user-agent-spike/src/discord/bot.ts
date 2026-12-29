import {
  type AgentApi,
  PromptError,
  type PromptErrorReason,
} from "../agent-api/agent-api"
import type { SessionKey } from "../controller/controller"
import { split } from "./split"
import type { DiscordStore } from "./store"

export interface Thread {
  id: string
  send(text: string): Promise<void>
  typing(): Promise<void>
}

export type Incoming = {
  authorId: string
  fromBot: boolean
  guildId: string | null
  /** 本文だけを渡す。引用や返信先は、第三者の発言を含みうる */
  text: string
  mentionsBot: boolean
  /** スレッド内の投稿なら、そのスレッド */
  thread: Thread | null
  startThread(name: string): Promise<Thread>
}

/** Bot を招待すると同名のロールもでき、入力候補ではどちらも選べるため、両方を Bot 宛てとみなす */
export function parseMention(content: string, botId: string, roleId?: string) {
  const targets = [`@!?${botId}`, ...(roleId ? [`@&${roleId}`] : [])]
  const text = content.replace(
    new RegExp(`<(?:${targets.join("|")})>`, "g"),
    "",
  )
  return { text, mentionsBot: text !== content }
}

export type BotOptions = {
  api: Pick<AgentApi, "prompt">
  store: DiscordStore
  guildId: string
  allowedUsers: ReadonlySet<string>
  typingMs?: number
}

const failures: Record<PromptErrorReason, string> = {
  "not-owner": "この会話は使えません。",
  busy: "前の依頼を処理しています。終わってから送ってください。",
  timeout: "時間切れで止めました。依頼を小さく分けて試してください。",
  llm: "LLM の呼び出しに失敗しました。時間をおいて試してください。",
}

export class Bot {
  constructor(private readonly options: BotOptions) {}

  async handle(message: Incoming) {
    const { store, guildId, allowedUsers } = this.options
    if (message.fromBot || message.guildId !== guildId) return
    if (!allowedUsers.has(message.authorId)) return
    const text = message.text.trim()
    if (!text) return

    if (message.thread) {
      const key = store.find(message.thread.id, message.authorId)
      if (key) await this.reply(message.thread, key, text)
      return
    }
    if (!message.mentionsBot) return
    const name = text.split("\n")[0]?.slice(0, 50) || "会話"
    const thread = await message.startThread(name)
    await this.reply(thread, store.link(thread.id, message.authorId), text)
  }

  private async reply(thread: Thread, key: SessionKey, text: string) {
    const typing = () => void thread.typing().catch(() => {})
    typing()
    // Discord の入力中表示は約 10 秒で消える。
    const timer = setInterval(typing, this.options.typingMs ?? 8000)
    let answer: string
    try {
      const reply = await this.options.api.prompt(key, text)
      answer = reply.text || "（返答がありませんでした）"
      if (reply.truncated)
        answer +=
          "\n\n（手順が多いため途中で止めました。「続けて」と送ると再開します）"
    } catch (error) {
      if (!(error instanceof PromptError)) throw error
      if (error.reason === "llm") console.error(error.message)
      answer = failures[error.reason]
    } finally {
      clearInterval(timer)
    }
    for (const part of split(answer)) await thread.send(part)
  }
}
