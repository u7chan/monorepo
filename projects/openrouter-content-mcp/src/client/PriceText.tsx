import type { ComponentChildren } from "preact"
import { formatAmount, unitSuffix } from "./format"
import type { PriceSummary, Section } from "./models"

export const SECTION_HEADINGS: Record<
  Section["group"],
  { title: string; caption: string }
> = {
  image: { title: "1 枚あたり", caption: "最安の設定で安い順" },
  megapixel: {
    title: "1 メガピクセルあたり",
    caption: "1024×1024 でおよそ 1 枚ぶん",
  },
  character: { title: "100 万文字あたり", caption: "入力した文字数で課金" },
  byte: {
    title: "100 万バイトあたり",
    caption: "日本語は 1 文字およそ 3 バイト",
  },
  token: {
    title: "100 万トークンあたり",
    caption: "1 回の額は長さやサイズで変わる",
  },
  minute: { title: "1 分あたり", caption: "生成した音声の長さで課金" },
  request: { title: "1 回あたり", caption: "" },
  unknown: { title: "価格不明", caption: "" },
  name: { title: "名前順", caption: "単価は最安の設定" },
}

export function PriceText({
  price,
}: {
  price?: PriceSummary
}): ComponentChildren {
  if (!price) return <span class="price caption">--</span>

  const { unit, side, minUsd, maxUsd, input } = price
  return (
    <span class="price">
      <span>
        <strong>{formatAmount(minUsd, unit)}</strong>
        {maxUsd > minUsd && `〜${formatAmount(maxUsd, unit)}`}
        <span class="caption">{unitSuffix(unit)}</span>
      </span>
      {side === "input" && unit === "token" && (
        <span class="caption">入力のみ</span>
      )}
      {input && (
        <span class="caption">
          入力 {formatAmount(input.costUsd, input.unit)}
          {input.unit !== unit && unitSuffix(input.unit)}
        </span>
      )}
    </span>
  )
}
