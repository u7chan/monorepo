import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import * as z from "zod/v4"
import type { Settings } from "./shared/contract"

export const modelNameSchema = z.string().trim().min(1).max(200)

const costMasterUrl = z
  .url({
    protocol: /^https?$/,
    error: "コストマスタの URL は http または https で指定してください",
  })
  .refine((value) => {
    const { username, password } = new URL(value)
    return username === "" && password === ""
  }, "コストマスタの URL に認証情報は含められません")

export const settingsPatchSchema = z.object({
  image: modelNameSchema.optional(),
  speech: z
    .object({ model: modelNameSchema, voice: modelNameSchema.optional() })
    .optional(),
  bgm: modelNameSchema.optional(),
  costMasterUrl: z.literal("").or(costMasterUrl).optional(),
})

export type SettingsPatch = z.infer<typeof settingsPatchSchema>

export type SettingsStore = ReturnType<typeof createSettingsStore>

export function createSettingsStore(dataDir: string, defaults: Settings) {
  const file = join(dataDir, "settings.json")
  let saved = readSaved(file)
  const current = (): Settings => ({ ...defaults, ...saved })

  return {
    current,
    update(patch: SettingsPatch) {
      const next = { ...saved, ...patch }
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`)
      renameSync(`${file}.tmp`, file)
      saved = next
      return current()
    },
  }
}

function readSaved(file: string): SettingsPatch {
  if (!existsSync(file)) return {}
  try {
    return settingsPatchSchema.parse(JSON.parse(readFileSync(file, "utf8")))
  } catch (cause) {
    // 環境変数の値で起動を続けると、選んだものと違うモデルで課金される
    throw new Error(
      `${file} を読み取れません。直すか、削除して環境変数の値に戻してください`,
      { cause },
    )
  }
}
