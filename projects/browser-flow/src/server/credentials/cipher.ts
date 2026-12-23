import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const algorithm = 'aes-256-gcm'
const ivLength = 12
const tagLength = 16

export type Cipher = ReturnType<typeof createCipher>

export function createCipher(secretKey: string) {
  if (!/^[a-f0-9]{64}$/i.test(secretKey))
    throw new Error(
      'BROWSER_FLOW_SECRET_KEY は 64 桁の 16 進数にしてください（openssl rand -hex 32）',
    )
  const key = Buffer.from(secretKey, 'hex')
  return {
    encrypt(value: string, place: string): string {
      const iv = randomBytes(ivLength)
      const cipher = createCipheriv(algorithm, key, iv).setAAD(Buffer.from(place))
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    },
    decrypt(encrypted: string, place: string): string {
      const source = Buffer.from(encrypted, 'base64')
      const decipher = createDecipheriv(algorithm, key, source.subarray(0, ivLength), {
        authTagLength: tagLength,
      })
        .setAAD(Buffer.from(place))
        .setAuthTag(source.subarray(ivLength, ivLength + tagLength))
      const data = source.subarray(ivLength + tagLength)
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    },
  }
}
