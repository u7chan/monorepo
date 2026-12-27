import { signal } from "hono/jsx/signal"
import { compareRows } from "../game/differences"
import { overview } from "../game/overview"
import { player } from "../player"
import { settings } from "../settings"
import type { Pair } from "../../shared/pair"

const context = signal(true)
const keys = "DFJK"

function Caption({
  id,
  counts,
  side,
}: {
  side?: "左" | "右" | undefined
  id: string
  counts: number[]
}) {
  return (
    <div class="overview-caption">
      {side ? (
        <select
          aria-label={side + "の譜面"}
          value={id}
          onChange={(e) => {
            const name = (e.currentTarget as HTMLSelectElement).value
            if (side === "左") {
              if (name === player.comparison.value)
                player.comparison.value = player.mode.value
              player.useArrangement(name)
            } else player.comparison.value = name
          }}
        >
          {["標準", ...player.variants.value.keys()].map((name) => (
            <option value={name} selected={name === id}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        <strong>{id}</strong>
      )}
      <span>
        左手 {counts[0]! + counts[1]!}　右手 {counts[2]! + counts[3]!}
      </span>
    </div>
  )
}

export function Overview({
  bars,
  close,
  move,
  span,
}: {
  bars: Pair["bars"]
  close?: () => void
  move?: (delta: number) => void
  span?: { value: number }
}) {
  const song = player.song.value
  const original = player.original.value
  const comparing =
    player.difficulty.value === "expert" &&
    player.mode.value !== "JSON" &&
    !!move &&
    player.variants.value.size > 0
  const other =
    player.reference.value ??
    (comparing
      ? (player.variants.value.get(player.comparison.value) ?? original)
      : undefined)
  const difficulty = player.difficulty.value
  const left = song?.charts.get(difficulty)?.track
  const right = other?.charts.get(difficulty)?.track
  if (!song || !left) return null
  const { timeline } = song
  const downward = settings.overviewDirection.value === "down"
  const orient = (ratio: number) => (downward ? ratio : 1 - ratio)
  const { slots, beats, counts, from, to, fraction } = overview(
    timeline,
    bars,
    left,
    right ?? left,
    context.value,
    player.duration,
  )
  const active = slots.filter((s) => !s.outside)
  const count = (kind: string) => active.filter((s) => s.kind === kind).length
  const nextDifference = () => {
    if (!right || !move) return
    const changed = compareRows(left, right).filter((r) => r.changed)
    const next =
      changed.find(
        (r) =>
          r.tick >
            timeline.toTick(player.position - settings.offset.value) + 0.01 &&
          r.tick >= (bars[0] - 1) * timeline.ticksPerBar,
      ) ?? changed[0]
    if (next) {
      if (
        next.tick >= bars[1] * timeline.ticksPerBar ||
        next.tick < (bars[0] - 1) * timeline.ticksPerBar
      )
        move(Math.floor(next.tick / timeline.ticksPerBar) + 1 - bars[0])
      player.clearLoop()
      player.seek(next.time + settings.offset.value)
    }
  }
  const size = span?.value ?? 4
  const cursor = (line: HTMLElement) => {
    const update = (ms: number) => {
      const at = fraction(timeline.toTick(ms - settings.offset.value))
      line.hidden = at < 0 || at > 1
      line.style.top = orient(at) * 100 + "%"
    }
    update(player.position)
    return player.onFrame((ms) => {
      update(ms)
      if (move && player.playing.value && !player.loop.value) {
        const bar =
          Math.floor(
            timeline.toTick(ms - settings.offset.value) / timeline.ticksPerBar,
          ) + 1
        if (bar > bars[1] || (bar >= 1 && bar < bars[0])) move(bar - bars[0])
      }
    })
  }
  const seek = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const tick = from + orient((e.clientY - box.top) / box.height) * (to - from)
    const nearest = slots.reduce(
      (best, slot) =>
        Math.abs(slot.tick - tick) < Math.abs(best - tick) ? slot.tick : best,
      Infinity,
    )
    const target =
      Math.abs(nearest - tick) < timeline.ticksPerBeat / 6 ? nearest : tick
    player.seek(Math.max(0, timeline.toMs(target) + settings.offset.value))
  }
  return (
    <section
      class={right ? "overview" : "overview single"}
      aria-label="区間全体の譜面"
    >
      <div class="overview-tools">
        {move ? (
          <div class="overview-pager">
            <button
              type="button"
              aria-label={"前の" + size + "小節"}
              disabled={bars[0] === 1}
              onClick={() => move(-size)}
            >
              ‹
            </button>
            <strong>{bars.join("〜")} 小節</strong>
            <button
              type="button"
              aria-label={"次の" + size + "小節"}
              disabled={
                timeline.toMs(bars[1] * timeline.ticksPerBar) >= player.duration
              }
              onClick={() => move(size)}
            >
              ›
            </button>
          </div>
        ) : (
          <>
            <button type="button" onClick={close}>
              ← 演奏画面
            </button>
            <strong>{bars.join("〜")} 小節</strong>
          </>
        )}
        <div class="overview-view">
          {comparing && (
            <button type="button" onClick={nextDifference}>
              次の差分
            </button>
          )}
          {span && (
            <select
              aria-label="表示する小節数"
              value={size}
              onChange={(e) =>
                (span.value = Number(
                  (e.currentTarget as HTMLSelectElement).value,
                ))
              }
            >
              {[2, 4, 8].map((n) => (
                <option selected={size === n} value={n}>
                  {n}小節ずつ
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-pressed={context.value ? "true" : "false"}
            onClick={() => (context.value = !context.value)}
          >
            前後の小節も表示
          </button>
        </div>
      </div>
      <div class="overview-labels">
        <Caption
          id={
            move
              ? right
                ? player.mode.value
                : difficulty.toUpperCase()
              : song.summary.id
          }
          side={comparing ? "左" : undefined}
          counts={counts[0]}
        />
        {comparing && (
          <button
            aria-label="左右入替"
            onClick={() => {
              const left = player.mode.value
              player.useArrangement(player.comparison.value)
              player.comparison.value = left
            }}
          >
            ⇄
          </button>
        )}
        {player.reference.value && (
          <button
            type="button"
            onClick={() => player.swap()}
            aria-label="左右入替"
          >
            ⇄
          </button>
        )}
        {other && (
          <Caption
            side={comparing ? "右" : undefined}
            id={move ? player.comparison.value : other.summary.id}
            counts={counts[1]}
          />
        )}
      </div>
      <div
        class="overview-grid"
        data-direction={downward ? "down" : "up"}
        style={`--beats:${beats.length}`}
        onClick={seek}
        title="クリックした位置に移動"
      >
        {beats.map((beat) => (
          <div
            class={
              "beat" +
              (beat.number ? " downbeat" : "") +
              (beat.outside ? " outside" : "")
            }
            style={{ top: orient(beat.at) * 100 + "%" }}
          >
            {beat.number && <b>{beat.number}</b>}
          </div>
        ))}
        {slots.map((slot) => (
          <div
            class={"overview-row" + (slot.outside ? " outside" : "")}
            style={{ top: orient(slot.at) * 100 + "%" }}
          >
            {(right ? [slot.left, slot.right] : [slot.left]).map((lanes) => (
              <div class="overview-lanes">
                {lanes.map((lane) => (
                  <i
                    class={lane === 1 || lane === 2 ? "inner" : ""}
                    style={{ gridColumn: String(lane + 1) }}
                  />
                ))}
              </div>
            ))}
            {slot.changed && <em class={slot.kind ?? ""} />}
          </div>
        ))}
        <div ref={cursor} class="overview-cursor" />
      </div>
      <div class="overview-keys">
        {(right ? counts : [counts[0]]).map((side) => (
          <div>
            {side.map((count, i) => (
              <span>
                {keys[i]} <small>{count}</small>
              </span>
            ))}
          </div>
        ))}
      </div>
      <div class="overview-legend">
        <button
          type="button"
          title="俯瞰譜面の向きを切り替える"
          onClick={() =>
            (settings.overviewDirection.value = downward ? "up" : "down")
          }
        >
          {downward ? "↓ 上から下" : "↑ 下から上"}
        </button>
        {right ? (
          <>
            <b>◆ 配置差 {count("placement")}</b>
            <b class="count">■ 打数差 {count("count")}</b>
            <b class="one-side">
              ◀ 左のみ {count("left")}　右のみ {count("right")} ▶
            </b>
          </>
        ) : (
          <span>譜面をクリックして移動</span>
        )}
      </div>
    </section>
  )
}
