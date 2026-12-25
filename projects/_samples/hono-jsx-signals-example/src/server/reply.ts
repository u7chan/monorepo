import { Hono } from 'hono'
import { streamText } from 'hono/streaming'

export const SAMPLE_REPLY = [
  '## signal でストリーム表示',
  '',
  '返答は **少しずつ** 届きます。本文は *メッセージごとの signal* に追記するので、一覧は再実行されません。',
  '',
  '### 流れ',
  '',
  "1. 返答用の `signal('')` を作る",
  '2. 一覧の signal に追加する',
  '3. 届いた分を本文に追記する',
  '',
  '```ts',
  "const reply = { id, content: signal('') }",
  'messages.value = [...messages.value, reply]',
  'reply.content.value += chunk',
  '```',
  '',
  '| 書き込む先 | 再実行されるもの |',
  '| --- | --- |',
  '| `messages` | 一覧 |',
  '| `content` | その本文だけ |',
  '',
  '- Markdown の描画は自作です',
  '- 詳しくは [Hono の signals ガイド](https://hono.dev/docs/guides/jsx-signal)',
  '',
  '> HTML はそのまま文字になります: <b>太字にはならない</b>',
  '',
  '---',
  '',
  '以上です。',
].join('\n')

const CHUNK_LENGTH = 3
const CHUNK_INTERVAL_MS = 25

// 文字列の index で切らない: サロゲートペアが分かれると文字が壊れる
const characters = Array.from(SAMPLE_REPLY)

export const reply = new Hono().get('/', (c) =>
  streamText(c, async (stream) => {
    for (let start = 0; start < characters.length && !stream.aborted; start += CHUNK_LENGTH) {
      await stream.write(characters.slice(start, start + CHUNK_LENGTH).join(''))
      await stream.sleep(CHUNK_INTERVAL_MS)
    }
  })
)
