import { mkdirSync } from "node:fs"
import { join } from "node:path"
import {
  type AnyThreadChannel,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
} from "discord.js"
import { createAgentApi } from "../agent-api/create"
import { required } from "../agent-api/env"
import { Bot, type Thread } from "./bot"
import { DiscordStore } from "./store"

process.umask(0o077)
const dataDir = process.env.DATA_DIR || "./data"
mkdirSync(dataDir, { recursive: true })

const allowedUsers = new Set(
  required("DISCORD_ALLOWED_USER_IDS")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean),
)
const bot = new Bot({
  api: createAgentApi(dataDir),
  store: new DiscordStore(join(dataDir, "discord.sqlite")),
  guildId: required("DISCORD_GUILD_ID"),
  allowedUsers,
})

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  // 返答に @everyone などが含まれても、通知を飛ばさない。
  allowedMentions: { parse: [], repliedUser: false },
})

function wrap(channel: AnyThreadChannel): Thread {
  return {
    id: channel.id,
    async send(text) {
      // リンクの展開を許すと、返答に埋め込まれた URL へ Discord がアクセスし、情報の持ち出しに使える。
      await channel.send({ content: text, flags: MessageFlags.SuppressEmbeds })
    },
    typing: () => channel.sendTyping(),
  }
}

client.on(Events.MessageCreate, async (message) => {
  try {
    const self = client.user
    if (!self) return
    const mention = new RegExp(`<@!?${self.id}>`, "g")
    await bot.handle({
      authorId: message.author.id,
      fromBot: message.author.bot || message.system,
      guildId: message.guildId,
      text: message.content.replace(mention, ""),
      mentionsBot: message.content.search(mention) >= 0,
      thread: message.channel.isThread() ? wrap(message.channel) : null,
      startThread: async (name) => wrap(await message.startThread({ name })),
    })
  } catch (error) {
    // Discord のエラーには、投稿の本文や ID を含むリクエストが付く。
    console.error(error instanceof Error ? error.name : "unknown error")
  }
})
client.once(Events.ClientReady, () => console.log("discord bot is ready"))
client.on(Events.Error, (error) => console.error(error.name))
await client.login(required("DISCORD_BOT_TOKEN"))
