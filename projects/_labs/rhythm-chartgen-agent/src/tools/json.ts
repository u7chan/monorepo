import { InputError } from "@arrange/shape"

export async function readBytes(path: string): Promise<Uint8Array> {
  try {
    return await Bun.file(path).bytes()
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === "ENOENT") {
      throw new InputError(`ファイルが見つかりません: ${path}`)
    }
    throw new InputError(`ファイルを読めません（${code}）: ${path}`)
  }
}

export function decodeJson(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new InputError(`JSON として読めません: ${path}`)
  }
}

export const readJson = async (path: string) =>
  decodeJson(await readBytes(path), path)

/** 人やモデルが読む出力用。時刻は 0.001 ms までに丸める */
export const formatJson = (value: unknown) =>
  JSON.stringify(
    value,
    (name, entry: unknown) =>
      name.endsWith("Ms") && typeof entry === "number"
        ? Math.round(entry * 1_000) / 1_000
        : entry,
    2,
  )
