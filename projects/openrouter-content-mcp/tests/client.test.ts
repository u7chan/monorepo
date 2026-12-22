import { describe, expect, test } from "bun:test"
import { formatAmount } from "../src/client/format"
import {
  buildSections,
  type Models,
  nextDraft,
  speechFor,
  summarizePrices,
} from "../src/client/models"
import type { CatalogModel, Price } from "../src/shared/contract"

const price = (costUsd: number, extra: Partial<Price> = {}): Price => ({
  unit: "image",
  side: "output",
  variant: "",
  costUsd,
  ...extra,
})

const model = (
  id: string,
  prices: Price[] = [],
  extra: Partial<CatalogModel> = {},
): CatalogModel => ({
  id,
  name: id,
  voices: [],
  prices,
  hidden: false,
  ...extra,
})

const idsOf = (
  models: CatalogModel[],
  options: Partial<Parameters<typeof buildSections>[1]> = {},
) =>
  buildSections(models, {
    sort: "cost",
    query: "",
    selected: "",
    ...options,
  }).map(({ group, entries }) => [group, entries.map((e) => e.model.id)])

describe("代表の単価", () => {
  test("解像度や品質ごとの単価は、最安から最高までの幅にする", () => {
    const summary = summarizePrices([
      price(0.21, { variant: "high_4k" }),
      price(0.01, { variant: "low_1k" }),
      price(0.04, { variant: "768" }),
    ])
    expect(summary).toMatchObject({ minUsd: 0.01, maxUsd: 0.21 })
  })

  test("加算オプションは最安に選ばない", () => {
    const summary = summarizePrices([
      price(0.001, { variant: "style_references" }),
      price(0.04),
    ])
    expect(summary).toMatchObject({ minUsd: 0.04, maxUsd: 0.04 })
  })

  test("入力と出力の単価があれば出力を使い、入力も添える", () => {
    const input = price(0.5, { unit: "token", side: "input" })
    const output = price(9, { unit: "token" })
    expect(summarizePrices([input, output])).toMatchObject({
      side: "output",
      minUsd: 9,
      input,
    })
  })
})

describe("入力の単価", () => {
  test("複数あれば、行の順によらず出力と同じ単位を添える", () => {
    const perCharacter = price(1, { unit: "character", side: "input" })
    const perToken = price(0.5, { unit: "token", side: "input" })
    const output = price(9, { unit: "token" })
    for (const inputs of [
      [perCharacter, perToken],
      [perToken, perCharacter],
    ]) {
      expect(summarizePrices([...inputs, output])?.input).toEqual(perToken)
    }
  })
})

describe("未保存の変更", () => {
  const saved: Models = {
    image: "a/image",
    speech: { model: "a/tts", voice: "Kore" },
    bgm: "a/bgm",
  }
  const draftAfter = (...patches: Partial<Models>[]) =>
    patches.reduce<Partial<Models>>(
      (draft, patch) => nextDraft(saved, draft, patch),
      {},
    )

  test("元のモデルに選び直した種類は、保存の対象に含めない", () => {
    expect(
      draftAfter({ image: "b/image" }, { image: "a/image" }, { bgm: "b/bgm" }),
    ).toEqual({ bgm: "b/bgm" })
  })

  test("話者だけの変更も対象にし、元の話者に戻せば含めない", () => {
    const changed = { speech: { model: "a/tts", voice: "Zephyr" } }
    expect(draftAfter(changed)).toEqual(changed)
    expect(draftAfter(changed, { speech: { ...saved.speech } })).toEqual({})
  })
})

describe("モデルの並び", () => {
  const models = [
    model("b/unknown"),
    model("b/token", [price(0.000009, { unit: "token" })]),
    model("a/input-only", [price(0.000001, { unit: "token", side: "input" })]),
    model("a/expensive", [price(0.2)]),
    model("z/cheap", [price(0.01)]),
    model("a/free", [price(0)]),
  ]

  test("安い順は単位ごとに分け、入力だけの単価と価格不明を後ろにする", () => {
    expect(idsOf(models)).toEqual([
      ["image", ["a/free", "z/cheap", "a/expensive"]],
      ["token", ["b/token", "a/input-only"]],
      ["unknown", ["b/unknown"]],
    ])
  })

  test("価格不明のモデルが間に挟まっても、安い順は崩れない", () => {
    const mixed = [
      model("a/expensive", [price(0.2)]),
      model("b/unknown"),
      model("c/cheap", [price(0.01)]),
    ]
    expect(idsOf(mixed)).toEqual([
      ["image", ["c/cheap", "a/expensive"]],
      ["unknown", ["b/unknown"]],
    ])
  })

  test("名前順は 1 つにまとめる", () => {
    expect(idsOf(models, { sort: "name" })).toEqual([
      [
        "name",
        [
          "a/expensive",
          "a/free",
          "a/input-only",
          "b/token",
          "b/unknown",
          "z/cheap",
        ],
      ],
    ])
  })

  test("大文字小文字を区別せず、名前と id で絞り込む", () => {
    const named = [model("a/x", [], { name: "Acme: X" }), model("b/acme-y")]
    expect(idsOf([...named, model("c/z")], { query: " ACME " })).toEqual([
      ["unknown", ["a/x", "b/acme-y"]],
    ])
  })

  test("「出さない」モデルは、選んでいるときだけ残す", () => {
    const hidden = [
      model("a/hidden", [], { hidden: true }),
      model("b/selected", [], { hidden: true }),
    ]
    expect(idsOf(hidden, { selected: "b/selected" })).toEqual([
      ["unknown", ["b/selected"]],
    ])
  })
})

describe("読み上げモデルを変えたときの話者", () => {
  const next = model("a/tts", [], { voices: ["Kore", "Zephyr"] })

  test.each([
    ["使える話者は引き継ぐ", next, "Zephyr", "Zephyr"],
    ["使えない話者は先頭の話者に変える", next, "alice", "Kore"],
    ["話者の一覧がないモデルでは外す", model("b/tts"), "alice", undefined],
  ])("%s", (_name, target, current, voice) => {
    expect(speechFor(target, current)).toEqual({ model: target.id, voice })
  })
})

test.each([
  [0.01125, "image", "$0.01125"],
  [0.000006, "token", "$6"],
  [0.0000000001, "token", "$0.0001"],
  [0, "character", "$0"],
] as const)("単価 %d（%s）は %s と表示する", (costUsd, unit, text) => {
  expect(formatAmount(costUsd, unit)).toBe(text)
})
