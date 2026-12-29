import { mkdirSync } from "node:fs"
import { join } from "node:path"
import {
  type AnyThreadChannel,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
} from "discord.js"
import { explain } from "../agent-api/bash-tool"
import { createAgentApi } from "../agent-api/create"
import { required } from "../agent-api/env"
import { Bot, describeStatus, parseMention, type Thread } from "./bot"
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
const guildId = required("DISCORD_GUILD_ID")
const { api, controller, model } = createAgentApi(dataDir)
const store = new DiscordStore(join(dataDir, "discord.sqlite"))
const bot = new Bot({
  api,
  store,
  guildId,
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
      return channel.send({ content: text, flags: MessageFlags.SuppressEmbeds })
    },
    typing: () => channel.sendTyping(),
  }
}

client.on(Events.MessageCreate, async (message) => {
  try {
    const self = client.user
    if (!self) return
    const role = message.guild?.roles.botRoleFor(self)
    await bot.handle({
      authorId: message.author.id,
      fromBot: message.author.bot || message.system,
      guildId: message.guildId,
      ...parseMention(message.content, self.id, role?.id),
      thread: message.channel.isThread() ? wrap(message.channel) : null,
      answer: async (text) => void (await message.reply(text)),
      startThread: async (name) => wrap(await message.startThread({ name })),
    })
  } catch (error) {
    // Discord のエラーには、投稿の本文や ID を含むリクエストが付く。
    console.error(error instanceof Error ? error.name : "unknown error")
  }
})
client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return
  if (interaction.commandName !== "status") return
  try {
    const discordId = interaction.user.id
    let content = "この Bot の利用を許可されていません。"
    if (interaction.guildId === guildId && allowedUsers.has(discordId)) {
      const session = store.find(interaction.channelId, discordId)
      content = await controller
        .status(store.userId(discordId), session?.sessionId)
        .then((status) => describeStatus(status, model, session !== null))
        .catch((error) => `⚠️ ${explain(error)}`)
    }
    await interaction.reply({ content, flags: MessageFlags.Ephemeral })
  } catch (error) {
    console.error(error instanceof Error ? error.name : "unknown error")
  }
})
client.once(Events.ClientReady, async (ready) => {
  await ready.application.commands.set(
    [{ name: "status", description: "作業領域の空きと残り時間を表示する" }],
    guildId,
  )
  console.log("discord bot is ready")
})
client.on(Events.Error, (error) => console.error(error.name))
await client.login(required("DISCORD_BOT_TOKEN"))
