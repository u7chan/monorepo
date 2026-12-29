import { type AgentApi, PromptError } from "../agent-api/agent-api"
import type { SessionKey, Status } from "../controller/controller"
import { Progress, type StatusMessage } from "./progress"
import { split } from "./split"
import type { DiscordStore } from "./store"

export interface Thread {
  id: string
  send(text: string): Promise<StatusMessage>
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
  answer(text: string): Promise<void>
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

function inlineCode(command: string) {
  const line = command.trim().split("\n")[0]?.replaceAll("`", "'") ?? ""
  const short = line.length > 100 ? `${line.slice(0, 100)}…` : line
  return `\`${short}${command.trim().includes("\n") ? " …" : ""}\``
}

function describeLlmError(detail: string) {
  const status = Number(/\b([45]\d\d)\b/.exec(detail)?.[1])
  if (status === 401 || status === 403)
    return `LLM の認証に失敗しました（${status}）。管理者が API キーを確認する必要があります。`
  if (status === 404 || detail.startsWith("unknown model"))
    return "このスレッドで使うモデルが見つかりません。チャンネルで Bot にメンションして、新しいスレッドを始めてください。"
  if (status === 429)
    return "LLM の利用上限に達しているか、混み合っています（429）。数分待って、もう一度送ってください。"
  if (status >= 500)
    return `LLM の提供元でエラーが起きています（${status}）。数分待って、もう一度送ってください。`
  if (/connect|network|fetch|socket|timed? ?out/i.test(detail))
    return "LLM のサーバーにつながりません。続くようなら、管理者による確認が必要です。"
  return "LLM が原因不明のエラーを返しました。詳細は Bot のログにあります。"
}

export function describeFailure(error: unknown, lastCommand?: string) {
  if (!(error instanceof PromptError))
    return "Bot の内部でエラーが起きました。管理者による確認が必要です。"
  switch (error.reason) {
    case "busy":
      return "このスレッドの前の依頼を処理中のため、今の投稿は受け付けていません。終わってから、もう一度送ってください。"
    case "timeout":
      return `制限時間内に終わらなかったため、止めました。${lastCommand ? `最後に実行したコマンド: ${inlineCode(lastCommand)}\n` : ""}依頼を小さく分けて送ってください。`
    case "not-owner":
      return "この会話は別の人のものです。"
    case "llm":
      return describeLlmError(error.detail ?? "")
  }
}

export function describeStatus(
  status: Status,
  model: string,
  inThread: boolean,
) {
  const { own, all, current } = status
  const minutes = Math.ceil((current?.expiresInMs ?? 0) / 60_000)
  const thread = current
    ? current.running
      ? "コマンドを実行中"
      : `使えます（約 ${minutes} 分後にファイルごと消えます。使うと延びますが、作り直すまでの上限があります）`
    : "まだありません（必要になったときに作ります）"
  return [
    ...(inThread ? [`**このスレッドの作業領域**: ${thread}`] : []),
    `**あなたの作業領域**: ${own.used} / ${own.limit}`,
    `**全員の作業領域**: ${all.used} / ${all.limit}`,
    `**モデル**: ${model}`,
  ].join("\n")
}

export class Bot {
  constructor(private readonly options: BotOptions) {}

  async handle(message: Incoming) {
    const { store, guildId, allowedUsers } = this.options
    if (message.fromBot || message.guildId !== guildId) return
    if (!allowedUsers.has(message.authorId)) return
    const text = message.text.trim()

    if (message.thread) {
      const key = store.find(message.thread.id, message.authorId)
      if (key && text) await this.reply(message.thread, key, text)
      else if (message.mentionsBot)
        await message.thread.send(
          key
            ? "本文がありません。依頼を書いて送ってください。"
            : "このスレッドでは依頼を受けられません。依頼できるのは、Bot へのメンションで始まったスレッドの、始めた人だけです。チャンネルで Bot にメンションすると、自分のスレッドを始められます。",
        )
      return
    }
    if (!message.mentionsBot) return
    if (!text) {
      await message.answer(
        "メンションに続けて依頼を書くと、スレッドを作って始めます。",
      )
      return
    }
    const name = text.split("\n")[0]?.slice(0, 50) || "会話"
    const thread = await message.startThread(name)
    await this.reply(thread, store.link(thread.id, message.authorId), text)
  }

  private async reply(thread: Thread, key: SessionKey, text: string) {
    const typing = () => void thread.typing().catch(() => {})
    typing()
    // Discord の入力中表示は約 10 秒で消える。
    const timer = setInterval(typing, this.options.typingMs ?? 8000)
    const progress = new Progress(thread)
    const notices = new Set<string>()
    let lastCommand: string | undefined
    let answer: string
    try {
      const reply = await this.options.api.prompt(key, text, {
        progress: ({ command }) => {
          lastCommand = command ?? lastCommand
          progress.show(
            command ? `🔧 実行中: ${inlineCode(command)}` : "💭 考えています",
          )
        },
        notice: (notice) => notices.add(notice),
      })
      answer = reply.text || "（返答がありませんでした）"
      if (reply.truncated)
        answer +=
          "\n\n⚠️ 手順の上限に達したため、途中で止めました。「続けて」と送ると再開します。"
    } catch (error) {
      // 想定外のエラーには、投稿の本文や ID が含まれうる。
      console.error(
        error instanceof PromptError
          ? error.message
          : error instanceof Error
            ? error.name
            : "unknown error",
      )
      answer = `⚠️ ${describeFailure(error, lastCommand)}`
    } finally {
      clearInterval(timer)
      await progress.finish()
    }
    const header = [...notices].map((notice) => `⚠️ ${notice}`)
    for (const part of split([...header, answer].join("\n")))
      await thread.send(part)
  }
}
