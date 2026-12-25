import { beforeEach, describe, expect, test } from "bun:test"
import { renderClaps } from "../src/client/audio/clap"
import { LEAD_IN_MS, Transport } from "../src/client/audio/transport"

type Started = {
  buffer: AudioBuffer
  when: number
  offset: number
  rate: number
  loop?: [number, number]
  stopped: boolean
  stopAt?: number
  fade: [value: number, at: number][]
}

const LATENCY = 0.05
let now: number
let started: Started[]
let transport: Transport

const music = { duration: 10 } as AudioBuffer
const clap = { duration: 10 } as AudioBuffer

const param = (fade: Started["fade"] = []) => ({
  value: 1,
  fade,
  setValueAtTime: (value: number, at: number) => void fade.push([value, at]),
  linearRampToValueAtTime: (value: number, at: number) =>
    void fade.push([value, at]),
  setTargetAtTime() {},
  cancelScheduledValues() {},
})

const node = () => ({ connect: (next: unknown) => next, gain: param() })

class FakeSource {
  buffer = music
  playbackRate = { value: 1 }
  loop = false
  loopStart = 0
  loopEnd = 0
  #record?: Started
  #fade: Started["fade"] = []

  connect(next: { gain: { fade: Started["fade"] } }) {
    this.#fade = next.gain.fade
    return next
  }

  start(when: number, offset: number) {
    this.#record = {
      buffer: this.buffer,
      when,
      offset,
      rate: this.playbackRate.value,
      loop: this.loop ? [this.loopStart, this.loopEnd] : undefined,
      stopped: false,
      fade: this.#fade,
    }
    started.push(this.#record)
  }

  stop(at = now) {
    this.#record!.stopped = true
    this.#record!.stopAt = at
  }
}

/** 音は出さず、どの波形をいつ・どこから鳴らしたかだけを記録する。 */
function fakeContext() {
  return {
    state: "running",
    addEventListener() {},
    destination: node(),
    get currentTime() {
      return now
    },
    // 耳に届くのは、書き出した時刻より LATENCY だけ前の音
    getOutputTimestamp: () => ({
      contextTime: now - LATENCY - glitch,
      performanceTime: now * 1000,
    }),
    resume: async () => {},
    createGain: node,
    createAnalyser: node,
    createBufferSource: () => new FakeSource(),
  } as unknown as AudioContext
}

let glitch = 0

function wait(seconds: number) {
  now += seconds
  transport.sync(now * 1000)
}

const heard = () => transport.positionAt(now * 1000)
const live = (buffer: AudioBuffer) =>
  started.filter((voice) => voice.buffer === buffer && !voice.stopped)

beforeEach(() => {
  now = 100
  glitch = 0
  started = []
  transport = new Transport(fakeContext())
  transport.load(music, clap)
  transport.sync(now * 1000)
})

describe("再生位置", () => {
  test("耳に届いている音の位置を返し、音が届くまでは開始位置で待つ", async () => {
    transport.seek(2000)
    await transport.play()
    expect(live(music)).toMatchObject([{ when: 100.02, offset: 2 }])
    expect(heard()).toBe(2000)
    wait(0.07)
    expect(heard()).toBeCloseTo(2000)
    wait(1)
    expect(heard()).toBeCloseTo(3000)
  })

  test("曲の頭からは、無音の助走を挟んで始まる", async () => {
    await transport.play()
    expect(heard()).toBe(-LEAD_IN_MS)
    expect(live(music)).toMatchObject([{ when: 100.02 + 1.5, offset: 0 }])
    wait(0.07 + 1.5)
    expect(heard()).toBeCloseTo(0)
  })

  test("フレームとキー入力の間の時刻も、滑らかに補間する", async () => {
    transport.seek(0)
    await transport.play()
    wait(1.07)
    expect(transport.positionAt(now * 1000 + 7)).toBeCloseTo(1007)
  })

  test("音切れで音の時計が遅れても、逆戻りせずに追いつく", async () => {
    transport.seek(0)
    await transport.play()
    wait(1)
    glitch = 0.05
    let previous = heard()
    for (let frame = 0; frame < 60; frame++) {
      wait(1 / 60)
      expect(heard()).toBeGreaterThan(previous)
      previous = heard()
    }
    // 1 秒の再生に、開始の遅れ・出力の遅れ・音切れを引いた位置
    expect(heard()).toBeCloseTo(2000 - 20 - 50 - 50, 0)
  })

  test("再生中に動かすと、前の音を止めて新しい位置から鳴らす", async () => {
    transport.seek(0)
    await transport.play()
    wait(1)
    transport.seek(7000)
    expect(live(music)).toMatchObject([{ when: 101.02, offset: 7 }])
    expect(live(clap)).toMatchObject([{ when: 101.02, offset: 7 }])
    wait(0.57)
    expect(heard()).toBeCloseTo(7500)
  })

  test("範囲の外へは動かない", () => {
    transport.seek(99_999)
    expect(heard()).toBe(10_000)
    transport.seek(-99_999)
    expect(heard()).toBe(-LEAD_IN_MS)
  })

  test("止めた位置から再開する", async () => {
    transport.seek(3000)
    await transport.play()
    wait(1.07)
    transport.pause(now * 1000)
    expect(heard()).toBeCloseTo(4000)
    expect(live(music)).toEqual([])
    await transport.play()
    expect(live(music)[0]!.offset).toBeCloseTo(4)
  })

  test("clear で音源・位置・ループを初期状態に戻す", async () => {
    transport.setLoop({ start: 1000, end: 3000 })
    transport.seek(2000)
    await transport.play()
    wait(0.57)
    transport.clear()
    expect(transport.playing).toBe(false)
    expect(transport.duration).toBe(0)
    expect(heard()).toBe(-LEAD_IN_MS)
    expect(live(music)).toEqual([])
    await transport.play()
    expect(transport.playing).toBe(false)
  })
})

describe("再生前の待ち", () => {
  test("譜面だけを手前から流し、止めた位置から音を出す", async () => {
    transport.seek(3000)
    await transport.play(2000)
    expect(heard()).toBe(1000)
    expect(live(music)[0]!.when).toBeCloseTo(102.02)
    expect(live(music)[0]!.offset).toBe(3)
    expect(live(clap)[0]!.offset).toBe(3)
    wait(1.07)
    expect(heard()).toBeCloseTo(2000)
    expect(transport.anchorAt(now * 1000)).toBe(3000)
    wait(1.5)
    expect(heard()).toBeCloseTo(3500)
    expect(transport.anchorAt(now * 1000)).toBeCloseTo(3500)
  })

  test("曲の頭では、助走と待ちの長い方だけを使う", async () => {
    await transport.play(1000)
    expect(heard()).toBe(-LEAD_IN_MS)
    transport.pause(now * 1000)
    await transport.play(4000)
    expect(heard()).toBe(-4000)
    expect(live(music)[0]!.when).toBeCloseTo(104.02)
  })

  test("待ちの間に止めても、再生を始めた位置に残る", async () => {
    transport.seek(3000)
    await transport.play(2000)
    wait(1.07)
    transport.pause(now * 1000)
    expect(heard()).toBe(3000)
  })

  test("音が出る瞬間からフェードインする", async () => {
    transport.seek(3000)
    await transport.play(2000)
    const { when, fade } = live(music)[0]!
    expect(when).toBeCloseTo(102.02)
    expect(fade).toEqual([
      [0, when],
      [1, when + 0.005],
    ])
  })

  test.each([1, 0.01])(
    "音が出る %p 秒前に止めると、予約した音は鳴らない",
    async (before) => {
      transport.seek(3000)
      await transport.play(2000)
      wait(2.02 - before)
      transport.pause(now * 1000)
      expect(started).toHaveLength(2)
      for (const voice of started) expect(voice.stopAt).toBeLessThan(voice.when)
    },
  )

  test("音が出る直前に速度を変えても、次の音に替わるまで途切れない", async () => {
    transport.seek(3000)
    await transport.play(2000)
    wait(2.01)
    transport.setRate(0.5)
    const [previous] = started
    expect(previous!.stopAt).toBeGreaterThan(live(music)[0]!.when)
  })

  test("待ちの間に速度を変えても、音は同じ位置から始まる", async () => {
    transport.seek(3000)
    await transport.play(2000)
    wait(1)
    transport.setRate(0.5)
    expect(live(music)[0]!.offset).toBe(3)
    expect(live(music)[0]!.when).toBeCloseTo(103.02)
  })

  test("区間を繰り返すときは待たない", async () => {
    transport.setLoop({ start: 1000, end: 3000 })
    transport.seek(2000)
    await transport.play(2000)
    expect(live(music)).toMatchObject([{ offset: 2, loop: [1, 3] }])
    wait(2.07 + 1.5)
    expect(heard()).toBeCloseTo(1500)
    expect(transport.anchorAt(now * 1000)).toBeCloseTo(1500)
  })
})

describe("速度と区間", () => {
  test("速度を変えても、音も表示も途切れずに続く", async () => {
    transport.seek(0)
    await transport.play()
    wait(2.07)
    transport.setRate(0.5)
    expect(live(music)[0]!.rate).toBe(0.5)
    expect(live(music)[0]!.offset).toBeCloseTo(2.07)
    // 新しい速さの音は、予約（20ms）と出力の遅れ（50ms）の後に届く
    expect(heard()).toBeCloseTo(2000)
    wait(0.07)
    expect(heard()).toBeCloseTo(2070)
    wait(1)
    expect(heard()).toBeCloseTo(2570)
  })

  test("区間を決めると、終わりから始めへ戻り続ける", async () => {
    transport.setLoop({ start: 1000, end: 3000 })
    transport.seek(2000)
    await transport.play()
    expect(live(music)).toMatchObject([{ offset: 2, loop: [1, 3] }])
    wait(1.57)
    expect(heard()).toBeCloseTo(1500)
    wait(2)
    expect(heard()).toBeCloseTo(1500)
  })

  test("区間より後ろで再生すると、区間の始めへ移る", async () => {
    transport.setLoop({ start: 1000, end: 3000 })
    transport.seek(5000)
    await transport.play()
    expect(live(music)).toMatchObject([{ offset: 1 }])
  })
})

describe("クラップ音", () => {
  test("難易度を変えると、曲を止めずにクラップ音だけを同じ位置から差し替える", async () => {
    transport.seek(0)
    await transport.play()
    wait(2.02)
    const other = { duration: 10 } as AudioBuffer
    transport.replaceClap(other)
    expect(live(music)).toMatchObject([{ when: 100.02 }])
    expect(live(clap)).toEqual([])
    expect(live(other)).toHaveLength(1)
    expect(live(other)[0]!.when).toBeCloseTo(102.04)
    expect(live(other)[0]!.offset).toBeCloseTo(2.02)
  })

  test.each(["clap", "click", "wood", "hat"] as const)(
    "%s はノーツの時刻ちょうどから鳴り、同時押しでも重ならない",
    (sound) => {
      const single = renderClaps([100], 48_000, 24_000, sound)
      expect(renderClaps([100, 100], 48_000, 24_000, sound)).toEqual(single)
      expect(single.findIndex((sample) => sample !== 0)).toBe(4_800)
      expect(Math.max(...single.map(Math.abs))).toBeWithin(0.2, 1)
      expect(single.slice(10_600).every((sample) => sample === 0)).toBe(true)
    },
  )
})
