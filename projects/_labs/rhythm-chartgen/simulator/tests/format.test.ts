import { describe, expect, test } from "bun:test"
import { formatElapsed } from "../src/client/ui/format"

describe("formatElapsed", () => {
  test("1 分未満は 0.1 秒単位で秒表記を返す", () => {
    expect(formatElapsed(-50)).toBe("0.0s")
    expect(formatElapsed(0)).toBe("0.0s")
    expect(formatElapsed(99)).toBe("0.0s")
    expect(formatElapsed(100)).toBe("0.1s")
    expect(formatElapsed(12_390)).toBe("12.3s")
    expect(formatElapsed(59_999)).toBe("59.9s")
  })

  test("1 分以上は分と 2 桁の秒で返す", () => {
    expect(formatElapsed(60_000)).toBe("1m00.0s")
    expect(formatElapsed(72_450)).toBe("1m12.4s")
    expect(formatElapsed(605_900)).toBe("10m05.9s")
  })
})
