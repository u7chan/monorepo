import { handOf, type Key, KEYS, mirrorKey } from "../keys"
import { type Chart, groupByTick } from "../tools/contract"
import type { Phrase, Slot } from "../tools/phrase"
import type { Placement } from "../tools/placement"
import { createTimeline } from "../tools/timeline"
import { isShort, pairId, sameKeyPairs } from "../validator/gaps"
import {
  expandSegment,
  type LastStruckMs,
  strike,
  struckBefore,
} from "./expand"
import type { Direction, Pattern, Plan, Segment } from "./plan"

export type AutoConditions = {
  /** 最長と最短の間隔の比がこれ以下なら等間隔とみなす */
  evenRatio: number
  /** 縦連を選ぶ最短の間隔。jackGapMs に対する倍率 */
  jackGapRatio: number
  /** 縦連の最大打数。まとまりや区間の境界をまたぐ反復にも適用する */
  jackMaxSlots: number
  /** 階段でゆっくり動かす最短の間隔。jackGapMs に対する倍率 */
  slowGapRatio: number
  trillMaxSlots: number
  /** 同じリズムが続くとき、この回数ごとに左右を反転する */
  mirrorAfter: number
  /** これより短い間隔で同じ手を続けると負荷とみなす */
  handSwitchMs: number
}

export const DEFAULT_CONDITIONS: AutoConditions = {
  evenRatio: 1.1,
  jackGapRatio: 1.25,
  jackMaxSlots: 3,
  slowGapRatio: 2,
  trillMaxSlots: 6,
  mirrorAfter: 4,
  handSwitchMs: 200,
}

type Shape = Exclude<Pattern, { pattern: "lanes" }>
type ShapeName = "alternate" | "trill" | "stairs" | "jack"
type Choice = { name: ShapeName; reason: string }
type Unit = { slots: Slot[]; rhythm: string; choice: Choice }
type Used = { shape: Shape; first: number; streak: number }
type Struck = { timeMs: number; lanes: readonly number[] }

type State = {
  unit: number
  struck: LastStruckMs
  previous: Struck | undefined
  /** レーンごとの、直前の打鍵位置まで続いている反復の打数 */
  repeats: readonly number[]
  /** リズムごとの、最後に選んだ動き */
  used: ReadonlyMap<string, Used>
}

/** これより短い等間隔では、交互・トリル・階段の違いがほとんど出ない */
const EVEN_RUN_SLOTS = 4

const LABELS: Record<ShapeName, string> = {
  alternate: "交互",
  trill: "トリル",
  stairs: "階段",
  jack: "縦連",
}

const DIRECTIONS: readonly Direction[] = ["right", "left"]

const TRILL_PAIRS: readonly [Key, Key][] = [
  ["F", "J"],
  ["D", "K"],
  ["D", "J"],
  ["F", "K"],
  ["D", "F"],
  ["J", "K"],
]

const SHAPES: Record<ShapeName, readonly Shape[]> = {
  alternate: KEYS.flatMap((start) =>
    DIRECTIONS.map((direction) => ({
      pattern: "alternate" as const,
      start,
      direction,
    })),
  ),
  trill: TRILL_PAIRS.flatMap(([start, partner]) => [
    { pattern: "trill" as const, start, partner },
    { pattern: "trill" as const, start: partner, partner: start },
  ]),
  stairs: (["loop", "fold"] as const).flatMap((turn) =>
    KEYS.flatMap((start) =>
      DIRECTIONS.map((direction) => ({
        pattern: "stairs" as const,
        start,
        direction,
        turn,
      })),
    ),
  ),
  jack: KEYS.map((start) => ({ pattern: "jack" as const, start })),
}

export function planAutomatically(
  original: Chart,
  phrase: Phrase,
  conditions: AutoConditions = DEFAULT_CONDITIONS,
): Plan {
  const units = splitIntoUnits(phrase, conditions)
  const allowed = new Set(
    sameKeyPairs(original.notes, createTimeline(original).toMs)
      .filter(({ gapMs }) => isShort(gapMs, phrase.jackGapMs))
      .map(pairId),
  )
  const following = nextStruck(phrase)
  const chords = [...groupByTick(original.notes)].map(([tick, notes]) => ({
    tick,
    lanes: notes.map(({ lane }) => lane),
  }))
  const repeatsAfter = countRepeats(
    chords
      .filter(({ tick }) => tick >= phrase.end.tick)
      .map(({ lanes }) => lanes)
      .toReversed(),
  ).current
  const deadEnds = new Set<string>()

  const segments = search({
    unit: 0,
    struck: struckBefore(phrase),
    previous: previousStruck(phrase),
    repeats: countRepeats(
      chords
        .filter(({ tick }) => tick < phrase.start.tick)
        .map(({ lanes }) => lanes),
    ).current,
    used: new Map(),
  })
  if (!segments) {
    throw new Error("元の配置を残す選択まで行き詰まりました")
  }
  return { version: 1, bars: phrase.bars, segments }

  function search(state: State): Segment[] | undefined {
    const unit = units[state.unit]
    if (!unit) return isClear(phrase.after, state.struck) ? [] : undefined
    const position = `${state.unit}:${state.struck.join(",")}`
    if (deadEnds.has(position)) return

    for (const { shape, reason } of optionsFor(unit, state)) {
      const segment: Segment = { ...shape, slots: rangeOf(unit), reason }
      const lanes = expandSegment(phrase, segment, state.struck)
      const struck = place(unit.slots, lanes, state.struck)
      if (!struck) continue
      const rest = search({
        unit: state.unit + 1,
        struck,
        previous: { timeMs: unit.slots.at(-1)!.timeMs, lanes: lanes.at(-1)! },
        repeats: countRepeats(lanes, state.repeats).current,
        used: remember(state, unit, shape),
      })
      if (rest) return [segment, ...rest]
    }
    deadEnds.add(position)
    return
  }

  function optionsFor(unit: Unit, state: State) {
    const { name, reason } = unit.choice
    const ranked = (shapes: readonly Shape[]) =>
      shapes
        .map((shape) => ({ shape, cost: costOf(shape, unit, state) }))
        .toSorted((a, b) => a.cost - b.cost)
        .map(({ shape }) => shape)

    const repeated = state.used.get(unit.rhythm)
    const again = repeated ? repeatOptions(repeated, conditions) : []
    const fallbacks = (["alternate", "trill", "stairs"] as const).filter(
      (other) => other !== name,
    )
    const options = [
      ...again,
      ...ranked(SHAPES[name]).map((shape) => ({
        shape,
        reason: `${reason}ため${LABELS[name]}`,
      })),
      ...fallbacks.flatMap((other) =>
        ranked(SHAPES[other]).map((shape) => ({
          shape,
          reason: `${reason}が、${LABELS[name]}では前後と詰まるため${LABELS[other]}`,
        })),
      ),
      {
        shape: { pattern: "keep" } as const,
        reason: "どのパターンも前後と詰まるため元の配置を維持",
      },
    ]
    // 除外すると、同時押しの連続のように避けられない反復で行き詰まる
    return options.toSorted(
      (a, b) =>
        Number(repeatsTooLong(a.shape, unit, state)) -
        Number(repeatsTooLong(b.shape, unit, state)),
    )
  }

  function repeatsTooLong(shape: Shape, unit: Unit, state: State) {
    const segment: Segment = { ...shape, slots: rangeOf(unit) }
    const { current, longest } = countRepeats(
      expandSegment(phrase, segment, state.struck),
      state.repeats,
    )
    const joined =
      state.unit === units.length - 1
        ? current.map((hits, lane) => hits && hits + repeatsAfter[lane]!)
        : []
    return Math.max(longest, ...joined) > conditions.jackMaxSlots
  }

  function costOf(shape: Shape, unit: Unit, state: State): number {
    const segment: Segment = { ...shape, slots: rangeOf(unit) }
    const lanes = expandSegment(phrase, segment, state.struck)
    let previous = state.previous
    let struck = state.struck
    let cost = 0
    for (const [index, slot] of unit.slots.entries()) {
      const current = { timeMs: slot.timeMs, lanes: lanes[index]! }
      cost += handCost(previous, current)
      for (const lane of current.lanes) {
        const rest = slot.timeMs - struck[lane]!
        if (rest < phrase.jackGapMs * conditions.jackGapRatio) cost += 0.5
      }
      if (handsOf(current.lanes).size < current.lanes.length) cost += 0.5
      struck = strike(struck, [slot], [current.lanes])
      previous = current
    }
    if (state.unit === units.length - 1 && following) {
      cost += handCost(previous, following)
    }
    // 交互は曲全体の土台になる動きなので、リズムごとに変えると覚えにくくなる
    if (shape.pattern === "alternate") return cost
    const elsewhere = [...state.used].filter(
      ([rhythm, used]) =>
        rhythm !== unit.rhythm && nameOf(used.shape) === nameOf(shape),
    )
    return cost + elsewhere.length * 0.25
  }

  function handCost(previous: Struck | undefined, current: Struck) {
    if (!previous) return 0
    if (current.timeMs - previous.timeMs >= conditions.handSwitchMs) return 0
    return handsOf(previous.lanes).intersection(handsOf(current.lanes)).size
  }

  function place(slots: Slot[], lanes: Placement, struck: LastStruckMs) {
    let current = struck
    for (const [index, slot] of slots.entries()) {
      for (const lane of lanes[index]!) {
        if (!isPlayable(lane, current[lane]!, slot)) return
      }
      current = strike(current, [slot], [lanes[index]!])
    }
    return current
  }

  function isClear(after: Phrase["after"], struck: LastStruckMs) {
    return after.every(
      (next, lane) => !next || isPlayable(lane, struck[lane]!, next),
    )
  }

  function isPlayable(
    lane: number,
    lastMs: number,
    { tick, timeMs }: { tick: number; timeMs: number },
  ) {
    if (!isShort(timeMs - lastMs, phrase.jackGapMs)) return true
    const last = [...phrase.slots, ...phrase.before].find(
      (struck) => struck?.timeMs === lastMs,
    )
    return (
      last !== undefined &&
      last !== null &&
      allowed.has(pairId({ lane, fromTick: last.tick, toTick: tick }))
    )
  }
}

function splitIntoUnits(phrase: Phrase, conditions: AutoConditions): Unit[] {
  const [beats, unit] = phrase.timeSignature
  const bar = (phrase.ppq * 4 * beats) / unit
  const length = beats % 2 === 0 ? bar / 2 : bar
  const groups = [
    ...Map.groupBy(phrase.slots, ({ offsetTicks }) =>
      Math.floor(offsetTicks / length),
    ),
  ].flatMap(([number, members]) =>
    separateEvenRun(members, conditions).map((slots) => ({
      slots,
      rhythm: slots
        .map(({ offsetTicks }) => offsetTicks - number * length)
        .join(" "),
    })),
  )
  return groups.map(({ slots, rhythm }) => {
    const repeats = groups.filter((other) => other.rhythm === rhythm).length
    return { slots, rhythm, choice: choose(slots, repeats, phrase, conditions) }
  })
}

function separateEvenRun(slots: Slot[], conditions: AutoConditions): Slot[][] {
  let best: [from: number, to: number] = [0, 0]
  for (let from = 0; from < slots.length; from++) {
    let to = from + 1
    while (to <= slots.length && isEven(slots.slice(from, to), conditions)) to++
    if (to - 1 - from > best[1] - best[0]) best = [from, to - 1]
  }
  const [from, to] = best
  if (to - from < EVEN_RUN_SLOTS) return [slots]
  return [slots.slice(0, from), slots.slice(from, to), slots.slice(to)].filter(
    (part) => part.length > 0,
  )
}

const apart = (slots: Slot[], steps: number) =>
  slots.slice(steps).map(({ timeMs }, index) => timeMs - slots[index]!.timeMs)

function isEven(slots: Slot[], { evenRatio }: AutoConditions) {
  const gaps = apart(slots, 1)
  return gaps.length === 0 || Math.max(...gaps) <= Math.min(...gaps) * evenRatio
}

function choose(
  slots: Slot[],
  repeats: number,
  { jackGapMs }: Phrase,
  conditions: AutoConditions,
): Choice {
  const gaps = apart(slots, 1)
  if (gaps.length === 0) {
    return { name: "alternate", reason: "1 か所だけの" }
  }
  const shortest = Math.min(...gaps)
  const returning = Math.min(...apart(slots, 2))
  const canReturn = !isShort(returning, jackGapMs)
  const summary = `${slots.length} か所・最短 ${Math.round(shortest)} ms`

  if (isEven(slots, conditions)) {
    const isSingle = slots.every(({ noteCount }) => noteCount === 1)
    if (
      isSingle &&
      slots.length <= conditions.jackMaxSlots &&
      shortest >= jackGapMs * conditions.jackGapRatio
    ) {
      return {
        name: "jack",
        reason: `間隔に余裕のある短い等間隔（${summary}）の`,
      }
    }
    if (slots.length >= EVEN_RUN_SLOTS) {
      if (!canReturn) {
        return {
          name: "stairs",
          reason: `1 つおきに同じ鍵へ戻れない等間隔（${summary}）の`,
        }
      }
      if (shortest >= jackGapMs * conditions.slowGapRatio) {
        return { name: "stairs", reason: `ゆったりした等間隔（${summary}）の` }
      }
      return slots.length <= conditions.trillMaxSlots
        ? { name: "trill", reason: `短い等間隔の刻み（${summary}）の` }
        : { name: "alternate", reason: `長い等間隔の刻み（${summary}）の` }
    }
  }
  if (slots.length >= 3 && repeats > 1 && canReturn) {
    return {
      name: "trill",
      reason: `区間内で ${repeats} 回現れるリズム（${summary}）の`,
    }
  }
  return {
    name: "alternate",
    reason: `繰り返さないか短いリズム（${summary}）の`,
  }
}

function repeatOptions(
  { shape, first, streak }: Used,
  { mirrorAfter }: AutoConditions,
) {
  const same = { shape, reason: `#${first} からと同じリズムなので同じ動き` }
  const flipped = {
    shape: mirror(shape),
    reason: `#${first} からと同じリズムを左右反転`,
  }
  return streak < mirrorAfter ? [same, flipped] : [flipped, same]
}

function remember({ used }: State, unit: Unit, shape: Shape) {
  if (shape.pattern === "keep") return used
  const last = used.get(unit.rhythm)
  const isSame = last !== undefined && nameOf(last.shape) === nameOf(shape)
  return new Map(used).set(unit.rhythm, {
    shape,
    first: unit.slots[0]!.index,
    streak: isSame ? last.streak + 1 : 1,
  })
}

function mirror(shape: Shape): Shape {
  if (shape.pattern === "keep") return shape
  const start = mirrorKey(shape.start)
  switch (shape.pattern) {
    case "jack":
      return { ...shape, start }
    case "trill":
      return { ...shape, start, partner: mirrorKey(shape.partner) }
    case "alternate":
    case "stairs":
      return {
        ...shape,
        start,
        direction: shape.direction === "left" ? "right" : "left",
      }
  }
}

function countRepeats(
  placement: Placement,
  before: readonly number[] = KEYS.map(() => 0),
) {
  let current = before
  let longest = 0
  for (const lanes of placement) {
    current = current.map((hits, lane) => (lanes.includes(lane) ? hits + 1 : 0))
    longest = Math.max(longest, ...current)
  }
  return { current, longest }
}

const nameOf = (shape: Shape) => JSON.stringify(shape)

const rangeOf = ({ slots }: Unit): [number, number] => [
  slots[0]!.index,
  slots.at(-1)!.index,
]

const handsOf = (lanes: readonly number[]) => new Set(lanes.map(handOf))

function previousStruck({ before }: Phrase): Struck | undefined {
  const latest = Math.max(
    ...before.map((neighbor) => neighbor?.timeMs ?? -Infinity),
  )
  return struckAt(before, latest)
}

function nextStruck({ after }: Phrase): Struck | undefined {
  const earliest = Math.min(
    ...after.map((neighbor) => neighbor?.timeMs ?? Infinity),
  )
  return struckAt(after, earliest)
}

function struckAt(neighbors: Phrase["before"], timeMs: number) {
  const lanes = neighbors.flatMap((neighbor) =>
    neighbor?.timeMs === timeMs ? [neighbor.lane] : [],
  )
  return lanes.length > 0 ? { timeMs, lanes } : undefined
}
