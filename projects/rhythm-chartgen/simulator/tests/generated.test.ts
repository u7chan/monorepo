import { describe, expect, test } from "bun:test"
import { createTrack } from "../src/client/game/session"
import { createLibrary } from "../src/server/library"
import {
  DIFFICULTIES,
  LANES,
  parseChart,
  parseMaster,
} from "../src/shared/contract"
import { createTimeline } from "../src/shared/timeline"

const root = process.env.SONGS_DIR ?? ""

describe.skipIf(root === "")("chartgen が書き出した曲", async () => {
  const library = createLibrary(root)
  const songs = root ? await library.list() : []

  test("1 曲以上ある", () => {
    expect(songs).not.toEqual([])
  })

  test.each(songs)("$id を読める", async ({ id, noteCounts }) => {
    const read = async (name: string) =>
      (await library.file(id, `${name}.json`))!.json()

    const master = parseMaster(await read("master"))
    const timeline = createTimeline(master.timing, master.audio.offsetMs)
    const nearest = timeline.ticksPerBeat / 8
    for (const { timeMs, tick, importance } of master.events) {
      expect(Math.abs(timeline.toTick(timeMs) - tick)).toBeLessThan(nearest)
      expect(importance).toBeWithin(0, 1.001)
    }

    const ids = new Set(master.events.map((event) => event.id))
    for (const difficulty of DIFFICULTIES) {
      const chart = parseChart(await read(difficulty))
      const { times, lanes } = createTrack(chart)
      expect(chart.difficulty).toBe(difficulty)
      expect(
        times.every((time) => time >= 0 && time < chart.audio.durationMs),
      ).toBe(true)
      expect(lanes.every((lane) => lane < LANES)).toBe(true)
      expect(
        chart.notes
          .flatMap((note) => note.sourceEventIds)
          .every((event) => ids.has(event)),
      ).toBe(true)
    }
    const counts = DIFFICULTIES.map((difficulty) => noteCounts[difficulty]!)
    expect(counts).toEqual(counts.toSorted((a, b) => a - b))
  })
})
