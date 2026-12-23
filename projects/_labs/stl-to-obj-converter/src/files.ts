import { unzipSync, zipSync } from "fflate"
import { toObj, type Options, type Part } from "./obj"
import { parseStl } from "./stl"

export type InputFile = { name: string; bytes: Uint8Array }
export type Loaded = { parts: Part[]; errors: string[] }

export function loadFiles(files: InputFile[]): Loaded {
  const errors: string[] = []
  const stls: InputFile[] = []

  for (const file of files) {
    if (/\.stl$/i.test(file.name)) {
      stls.push(file)
    } else if (/\.zip$/i.test(file.name)) {
      try {
        const found = readZip(file.bytes)
        if (found.length === 0) errors.push(`${file.name}: STL が入っていません`)
        stls.push(...found)
      } catch {
        errors.push(`${file.name}: zip を開けませんでした`)
      }
    } else {
      errors.push(`${file.name}: STL か zip を選んでください`)
    }
  }

  stls.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }))

  const parts: Part[] = []
  const used = new Set<string>()
  for (const { name, bytes } of stls) {
    try {
      const mesh = parseStl(bytes)
      parts.push({ name: unique(name.replace(/\.stl$/i, ""), used), mesh })
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { parts, errors }
}

export function toObjZip(parts: Part[], options: Options): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  return zipSync(
    Object.fromEntries(
      parts.map((part) => [`${part.name}.obj`, encoder.encode(toObj([part], options))]),
    ),
  )
}

function readZip(bytes: Uint8Array): InputFile[] {
  const entries = unzipSync(bytes, {
    filter: ({ name }) => /\.stl$/i.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name),
  })
  return Object.entries(entries).map(([path, content]) => ({
    name: decodeName(path).split(/[\\/]/).at(-1)!,
    bytes: content,
  }))
}

// macOS の Finder は UTF-8 の印を付けずに UTF-8 の名前を書くため、fflate は Latin-1 として返す
function decodeName(name: string): string {
  const codes = Array.from(name, (char) => char.codePointAt(0)!)
  if (codes.some((code) => code > 0xff)) return name
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(codes))
  } catch {
    return name
  }
}

function unique(name: string, used: Set<string>): string {
  let candidate = name
  for (let n = 2; used.has(candidate); n++) candidate = `${name}-${n}`
  used.add(candidate)
  return candidate
}
