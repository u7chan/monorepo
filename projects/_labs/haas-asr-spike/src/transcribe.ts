import OpenAI from 'openai'
import { decode, wav } from './audio'

const path = Bun.argv[2]
if (!path) throw new Error('Usage: bun run transcribe FILE')
const client = new OpenAI({ baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:8080/v1', apiKey: 'unused', maxRetries: 0 })
const file = new File([wav(await decode(path))], 'audio.wav')
const result = await client.audio.transcriptions.create({ model: 'Haas-ja-v1.5', file, chunking_strategy: 'auto' })
console.log(result.text)
