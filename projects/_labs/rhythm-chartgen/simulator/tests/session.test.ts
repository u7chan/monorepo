import { describe, expect, test } from "bun:test"
import {
  accuracy,
  createTrack,
  HIT,
  type JudgeEvent,
  MISSED,
  PENDING,
  Session,
  SKIPPED,
} from "../src/client/game/session"
import { chartOf } from "./helpers"

// 0ms・500ms・1000ms（同時押し）・1500ms
const track = createTrack(
  chartOf([
    [0, 0],
    [480, 1],
    [960, 0],
    [960, 3],
    [1440, 1],
  ]),
)

function start({ auto = false } = {}) {
  const events: JudgeEvent[] = []
  const session = new Session(track, auto, (event) => events.push(event))
  return { session, events }
}

describe("待ちを挟んだ再開", () => {
  test("再開位置より前のノーツは叩けず、成績はそのまま続く", () => {
    const { session } = start()
    session.press(0, 0)
    session.advance(590)
    session.closeBefore(590)
    expect(session.states[1]).toBe(SKIPPED)
    session.press(1, 500)
    session.advance(700)
    expect(session.tally).toMatchObject({
      counts: { perfect: 1, great: 0, good: 0, miss: 0 },
      combo: 1,
    })
  })

  test("再開位置ちょうどのノーツは、早めに叩ける", () => {
    const { session } = start()
    session.closeBefore(500)
    expect(session.states[1]).toBe(PENDING)
    session.press(1, 470)
    expect(session.tally.counts.perfect).toBe(1)
  })

  test("自動演奏では、再開位置より前のノーツを叩いたことにする", () => {
    const { session } = start({ auto: true })
    session.closeBefore(500)
    expect(session.tally.counts.perfect).toBe(1)
    session.advance(500)
    expect(session.tally.counts.perfect).toBe(2)
  })
})

describe("手動プレイ", () => {
  test("押した時刻のずれで判定が変わり、早い・遅いを数える", () => {
    const { session, events } = start()
    session.press(0, -40)
    session.press(1, 570)
    session.press(0, 900)
    session.press(3, 1000)
    expect(events).toEqual([
      { lane: 0, judgement: "perfect", error: -40 },
      { lane: 1, judgement: "great", error: 70 },
      { lane: 0, judgement: "good", error: -100 },
      { lane: 3, judgement: "perfect", error: 0 },
    ])
    expect(session.tally).toMatchObject({
      combo: 4,
      fast: 2,
      slow: 1,
      errorSum: -70,
    })
  })

  test("範囲の外や別のレーンを押しても、何も起きない", () => {
    const { session, events } = start()
    session.press(0, -121)
    session.press(2, 0)
    session.press(1, 0)
    expect(events).toEqual([])
    expect([...session.states]).toEqual([0, 0, 0, 0, 0])
  })

  test("押し損ねると MISS になってコンボが切れ、最大コンボは残る", () => {
    const { session, events } = start()
    session.press(0, 0)
    session.advance(620)
    expect(events).toHaveLength(1)
    session.advance(621)
    expect(events.at(-1)).toMatchObject({ lane: 1, judgement: "miss" })
    expect(session.tally).toMatchObject({ combo: 0, maxCombo: 1 })
    expect(session.states[1]).toBe(MISSED)
  })

  test("同じレーンに続くノーツは、早い方から 1 つずつ叩く", () => {
    const close = createTrack(
      chartOf([
        [0, 0],
        [96, 0],
      ]),
    )
    const events: JudgeEvent[] = []
    const session = new Session(close, false, (event) => events.push(event))
    session.press(0, 50)
    session.press(0, 100)
    expect(events.map(({ error }) => error)).toEqual([50, 0])
  })

  test("途中から始めると、過ぎたノーツは成績に含めず、後のノーツを叩き直せる", () => {
    const { session, events } = start()
    session.press(0, 0)
    session.advance(2000)
    session.seek(1000)
    expect([...session.states]).toEqual([
      SKIPPED,
      SKIPPED,
      PENDING,
      PENDING,
      PENDING,
    ])
    expect(accuracy(session.tally)).toBeUndefined()
    events.length = 0
    session.press(3, 1000)
    session.advance(1000)
    expect(events).toHaveLength(1)
    expect(accuracy(session.tally)).toBe(1)
  })
})

describe("自動演奏", () => {
  test("ノーツの時刻を過ぎるたびに PERFECT で叩く", () => {
    const { session, events } = start({ auto: true })
    session.advance(499)
    expect(events).toHaveLength(1)
    session.advance(1000)
    expect(events.map(({ lane }) => lane)).toEqual([0, 1, 0, 3])
    session.advance(1500)
    expect(session.tally.counts.perfect).toBe(track.times.length)
  })

  test("どこへ移っても、その位置まで叩き終えた成績になる", () => {
    const { session, events } = start({ auto: true })
    session.seek(1200)
    expect(session.tally).toMatchObject({
      combo: 4,
      maxCombo: 4,
      counts: { perfect: 4 },
    })
    expect([...session.states]).toEqual([HIT, HIT, HIT, HIT, PENDING])
    session.seek(100)
    expect(session.tally.combo).toBe(1)
    expect(events).toEqual([])
  })

  test("キーを押しても判定しない", () => {
    const { session, events } = start({ auto: true })
    session.press(0, 0)
    expect(events).toEqual([])
  })
})

describe("達成率", () => {
  test("判定ごとの重みの平均になる", () => {
    const { session } = start()
    session.press(0, 0)
    session.press(1, 560)
    session.press(0, 1100)
    session.advance(5000)
    expect(accuracy(session.tally)).toBeCloseTo((1 + 0.7 + 0.4 + 0 + 0) / 5)
  })
})
