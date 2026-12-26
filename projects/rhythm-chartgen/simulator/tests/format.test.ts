import { describe, expect, test } from "bun:test"
import {
  chartFileName,
  discardWarning,
  formatElapsed,
} from "../src/client/ui/format"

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

describe("discardWarning", () => {
  test("消えるものがなければ警告しない", () => {
    expect(discardWarning(0, false)).toBeUndefined()
  })

  test("未保存のアレンジと途中の生成を知らせる", () => {
    expect(discardWarning(2, false)).toBe(
      "保存していないアレンジ2件が消えます。",
    )
    expect(discardWarning(0, true)).toBe("途中の生成が消えます。")
    expect(discardWarning(1, true)).toBe(
      "保存していないアレンジ1件と途中の生成が消えます。",
    )
  })
})

describe("chartFileName", () => {
  test("ファイル名に使えない文字を置き換える", () => {
    expect(chartFileName("夜の曲", "AIアレンジ 1")).toBe(
      "夜の曲 - AIアレンジ 1.json",
    )
    expect(chartFileName('A: "B"?', "標準")).toBe("A_ _B__ - 標準.json")
  })
})
