import { type Signal, signal } from "hono/jsx/signal"
import type { ClapSound } from "./audio/clap"
import { adjustHiSpeed, HI_SPEED } from "./stage/hiSpeed"
import type { NoteColors } from "./stage/scene"

const PREFIX = "rhythm-chartgen:"

function stored<T>(name: string, initial: T): Signal<T> {
  const key = PREFIX + name
  let value = initial
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null")
    if (typeof saved === typeof initial) value = saved
  } catch {
    // 保存を禁じたブラウザや壊れた値では、既定値のまま動かす
  }
  const state = signal(value)
  state.subscribe((next) => {
    try {
      // 既定値まで保存すると、後で既定値を変えても、一度開いた人には届かない
      if (next === initial) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // 同上
    }
  })
  return state
}

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches

export const settings = {
  overviewDirection: stored<"up" | "down">("overviewDirection", "up"),
  hiSpeed: stored("hiSpeed", HI_SPEED.initial),
  /** 再生速度の倍率。音程も一緒に変わる */
  rate: stored("rate", 1),
  /** 判定と表示を遅らせる量（ms） */
  offset: stored("offset", 0),
  volume: stored("volume", 0.8),
  auto: stored("auto", true),
  clap: stored("clap", false),
  clapSound: stored<ClapSound>("clapSound", "clap"),
  clapVolume: stored("clapVolume", 0.8),
  /** 再生を始めてから音が出るまでの拍数 */
  waitBeats: stored("waitBeats", 4),
  wall: stored("wall", !calm),
  events: stored("events", false),
  noteColors: stored<NoteColors>("noteColors", "lane"),
  noteEffects: stored("noteEffects", true),
  meter: stored("meter", false),
}

export function changeHiSpeed(amount: number) {
  settings.hiSpeed.value = adjustHiSpeed(settings.hiSpeed.value, amount)
}
