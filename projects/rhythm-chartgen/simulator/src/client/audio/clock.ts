const GAIN = 0.12
const MAX_SLEW = 0.25
const JUMP_SECONDS = 0.2

/**
 * いま耳に届いている音の、AudioContext 上の時刻を求める。
 * `currentTime` は数 ms ごとの段階で進み、出力までの遅れも含まないため、そのまま描画に使うとカクつく。
 */
export class OutputClock {
  #offset = 0
  #syncedAt?: number

  constructor(private readonly context: AudioContext) {}

  /** @param time `performance.now()` と同じ起点の時刻（ms） */
  sync(time: number) {
    const measured = this.#measure()
    const drift = measured - this.#offset
    if (this.#syncedAt === undefined || Math.abs(drift) > JUMP_SECONDS) {
      this.#offset = measured
    } else {
      // 音切れで音の時計が遅れたとき、一度に合わせると譜面が逆戻りして見える
      const limit = (Math.max(time - this.#syncedAt, 0) / 1000) * MAX_SLEW
      this.#offset += Math.min(Math.max(drift * GAIN, -limit), limit)
    }
    this.#syncedAt = time
  }

  contextTimeAt(time: number) {
    return time / 1000 + this.#offset
  }

  #measure() {
    const { contextTime = 0, performanceTime = 0 } =
      this.context.getOutputTimestamp()
    if (performanceTime > 0) return contextTime - performanceTime / 1000
    const latency = this.context.outputLatency || this.context.baseLatency || 0
    return this.context.currentTime - latency - performance.now() / 1000
  }
}
