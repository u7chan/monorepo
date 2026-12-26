import { describe, expect, test } from "bun:test"
import { adjustHiSpeed, HI_SPEED, travelMs } from "../src/client/stage/hiSpeed"

describe("ハイスピード", () => {
  test("0.1 刻みで何度動かしても、端数が残らない", () => {
    let value = HI_SPEED.initial
    for (let i = 0; i < 37; i++) value = adjustHiSpeed(value, 0.1)
    expect(value).toBe(11.7)
    for (let i = 0; i < 37; i++) value = adjustHiSpeed(value, -0.1)
    expect(value).toBe(HI_SPEED.initial)
  })

  test("範囲の端で止まる", () => {
    expect(adjustHiSpeed(19.8, 0.5)).toBe(20)
    expect(adjustHiSpeed(1.2, -0.5)).toBe(1)
  })

  test("2 倍にすると、ノーツが見えている時間は半分になる", () => {
    expect(travelMs(8)).toBe(500)
    expect(travelMs(16)).toBe(250)
  })
})
