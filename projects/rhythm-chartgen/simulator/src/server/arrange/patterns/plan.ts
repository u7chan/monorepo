import { type Key, KEYS } from "../keys"
import {
  array,
  type Check,
  InputError,
  integer,
  isRecord,
  number,
  object,
  oneOf,
  optional,
  pair,
  text,
} from "../shape"
import type { BarRange, Phrase } from "../tools/phrase"

export type Direction = "right" | "left"

export type Pattern =
  | { pattern: "alternate"; start: Key; direction?: Direction }
  | { pattern: "trill"; start: Key; partner: Key }
  | {
      pattern: "stairs"
      start: Key
      direction: Direction
      /** 端に着いたら反対の端へ飛ぶ（loop、既定）か、折り返す（fold）か */
      turn?: "loop" | "fold"
    }
  | { pattern: "jack"; start: Key }
  /** 打鍵位置を空白で区切ったキー。例: "D J DK" */
  | { pattern: "lanes"; lanes: string }
  | { pattern: "keep" }

export type Segment = Pattern & {
  /** 打鍵位置の最初と最後の番号。両端を含む */
  slots: [first: number, last: number]
  reason?: string
}

export type JackException = {
  key: Key
  slots: [first: number, last: number]
  minGapMs: number
  maxNotes: number
}

/** どの segments にも入らない打鍵位置は元の配置のまま残る */
export type Plan = {
  version: 1
  bars: BarRange
  segments: Segment[]
  jackExceptions?: JackException[]
}

const key = oneOf(...KEYS)
const direction = oneOf("right", "left")
const slots = pair(integer({ min: 0 }))

const patternFields: Record<Pattern["pattern"], Record<string, Check>> = {
  alternate: { start: key, direction: optional(direction) },
  trill: { start: key, partner: key },
  stairs: {
    start: key,
    direction,
    turn: optional(oneOf("loop", "fold")),
  },
  jack: { start: key },
  lanes: { lanes: text },
  keep: {},
}

const segmentShape: Check = (value, path) => {
  const names = Object.keys(patternFields)
  const name = isRecord(value) ? value.pattern : undefined
  object({ pattern: oneOf(...names) })(value, path)
  object(
    {
      pattern: text,
      slots,
      reason: optional(text),
      ...patternFields[name as Pattern["pattern"]],
    },
    { exact: true },
  )(value, path)
}

const planShape = object(
  {
    version: oneOf(1),
    bars: pair(integer({ min: 1 })),
    segments: array(segmentShape),
    jackExceptions: optional(
      array(
        object(
          {
            key,
            slots,
            minGapMs: number({ above: 0 }),
            maxNotes: integer({ min: 2 }),
          },
          { exact: true },
        ),
      ),
    ),
  },
  { exact: true },
)

export function parsePlan(data: unknown, path = "計画"): Plan {
  planShape(data, path)
  return data as Plan
}

export function checkPlan(plan: Plan, phrase: Phrase) {
  if (plan.bars.join("-") !== phrase.bars.join("-")) {
    throw new InputError(
      `計画: 区間が違います（計画 ${plan.bars.join("-")} 小節、指定 ${phrase.bars.join("-")} 小節）`,
    )
  }
  let covered = -1
  for (const [index, segment] of plan.segments.entries()) {
    const path = `計画.segments[${index}]`
    checkSlots(segment.slots, phrase, path)
    if (segment.slots[0] <= covered) {
      throw new InputError(
        `${path}: 番号の順に、重ならないように並べてください（#${segment.slots[0]}）`,
      )
    }
    covered = segment.slots[1]
    if (segment.pattern === "trill" && segment.start === segment.partner) {
      throw new InputError(`${path}: トリルには異なる 2 つのキーが必要です`)
    }
    if (segment.pattern === "lanes") parseLanes(segment, path)
  }
  checkExceptions(plan.jackExceptions ?? [], phrase)
}

export function checkExceptions(
  exceptions: readonly JackException[],
  phrase: Phrase,
) {
  for (const [index, exception] of exceptions.entries()) {
    const path = `縦連の例外[${index}]`
    checkSlots(exception.slots, phrase, path)
    if (exception.minGapMs >= phrase.jackGapMs) {
      throw new InputError(
        `${path}: minGapMs は通常の下限 ${phrase.jackGapMs} ms より短くしてください`,
      )
    }
    // 重なりを許すと、範囲を継ぎ足して最大打数を超える縦連を通せてしまう
    const overlapping = exceptions
      .slice(0, index)
      .some(
        ({ key, slots: [first, last] }) =>
          key === exception.key &&
          first <= exception.slots[1] &&
          exception.slots[0] <= last,
      )
    if (overlapping) {
      throw new InputError(`${path}: 同じキーの例外の範囲が重なっています`)
    }
  }
}

export function parseLanes(
  { lanes, slots: [first, last] }: Extract<Segment, { pattern: "lanes" }>,
  path = "lanes",
): number[][] {
  const chords = lanes.trim().split(/\s+/)
  if (chords.length !== last - first + 1) {
    throw new InputError(
      `${path}: 打鍵位置は ${last - first + 1} か所ですが、${chords.length} か所分のキーが指定されています`,
    )
  }
  return chords.map((chord, index) =>
    [...chord].map((name) => {
      const lane = KEYS.indexOf(name as Key)
      if (lane < 0) {
        throw new InputError(
          `${path}: #${first + index} の「${name}」は ${KEYS.join(" / ")} のどれでもありません`,
        )
      }
      return lane
    }),
  )
}

function checkSlots(
  [first, last]: [number, number],
  phrase: Phrase,
  path: string,
) {
  if (first > last || last >= phrase.slots.length) {
    throw new InputError(
      `${path}: slots は #0〜#${phrase.slots.length - 1} の範囲で、小さい番号から指定してください（${first}-${last}）`,
    )
  }
}
