import { KINDS, type Kind } from "../shared/contract"

export type History = Record<Kind, string[]>

const STORAGE_KEY = "openrouter-content-mcp:prompts"

export const SAMPLES: Record<Kind, string> = {
  image: "夕暮れの海辺に立つ灯台、水彩画風",
  speech: "こんにちは。読み上げのテストです。",
  bgm: "落ち着いたローファイ、ピアノ中心、テンポはゆっくり",
}

export function addPrompt(history: History, kind: Kind, text: string): History {
  const prompt = text.trim()
  if (prompt === "" || prompt === SAMPLES[kind]) return history
  const rest = history[kind].filter((item) => item !== prompt)
  return { ...history, [kind]: [prompt, ...rest] }
}

export function removePrompt(
  history: History,
  kind: Kind,
  prompt: string,
): History {
  return { ...history, [kind]: history[kind].filter((item) => item !== prompt) }
}

export function clearPrompts(history: History, kind: Kind): History {
  return { ...history, [kind]: [] }
}

export function parseHistory(raw: string | null): History {
  let saved: Partial<Record<Kind, unknown>> | null = null
  try {
    saved = JSON.parse(raw ?? "null")
  } catch {
    // 壊れた履歴のために画面全体を止めず、空として扱う
  }
  const promptsOf = (kind: Kind) => {
    const items = saved?.[kind]
    return Array.isArray(items)
      ? items.filter((item) => typeof item === "string")
      : []
  }
  return Object.fromEntries(
    KINDS.map((kind) => [kind, promptsOf(kind)]),
  ) as History
}

export function loadHistory(fallback = parseHistory(null)): History {
  try {
    return parseHistory(localStorage.getItem(STORAGE_KEY))
  } catch {
    return fallback
  }
}

export function saveHistory(history: History) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history))
  } catch (error) {
    // 保存できなくても、開いている間は画面の状態だけで選び直せる
    console.warn(error)
  }
}
