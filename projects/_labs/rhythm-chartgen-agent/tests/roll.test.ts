import { expect, test } from "bun:test"
import { rollCandidate } from "../src/roll"
import { handOf } from "../src/keys"
import { validate } from "../src/validator/validate"
import { BAR, phraseOf } from "./helpers"

const end = BAR * 4
const first = end - 960
function example(exit = "FJ") {
  const song = phraseOf(
    [
      [0, "D"],
      [first - 240, "DK"],
      [first, "FJK"],
      [first + 120, ""],
      [first + 240, "D"],
      [first + 360, "J"],
      [first + 480, "F"],
      [first + 600, ""],
      [first + 720, "DK"],
      [first + 840, ""],
      [end, exit],
    ],
    { tempoMap: [{ tick: 0, bpm: 150 }] },
  )
  return song
}

test("16分の8位置を左右4打ずつにし、前後の同時押しとイベントを保つ", () => {
  const song = example()
  const { chart: original, phrase, master } = song
  const { chart, report } = rollCandidate(song, phrase, "4:3")
  expect(report.ok).toBe(true)
  expect(report.load.candidate.hands.left?.notes).toBe(6)
  expect(report.load.candidate.hands.right?.notes).toBe(5)
  expect(chart.notes.slice(0, 3)).toEqual(original.notes.slice(0, 3))
  expect(chart.notes.slice(-2)).toEqual(original.notes.slice(-2))
  const notes = chart.notes.slice(3, -2)
  expect(notes).toHaveLength(8)
  expect(new Set(notes.map((n) => n.lane)).size).toBe(2)
  for (const [i, note] of notes.entries()) {
    expect(note.tick).toBe(first + i * 120)
    expect(note.sourceEventIds).toEqual([master.events[i + 2]!.id])
    if (i) expect(handOf(note.lane)).not.toBe(handOf(notes[i - 1]!.lane))
  }
  expect([1, 2]).not.toContain(notes.at(-1)!.lane)
  expect(
    validate({ original, candidate: chart, phrase }).violations.map(
      (v) => v.code,
    ),
  ).toContain("note-count")
})

test("次の小節の同時押しに接続できなければ原本を保持する", () => {
  const song = example("DFJK")
  const original = structuredClone(song.chart)
  expect(() => rollCandidate(song, song.phrase, "4:3")).toThrow("同鍵間隔")
  expect(song.chart).toEqual(original)
})

test("区間外、連打のない小節、発音候補の欠落を拒む", () => {
  const song = example()
  expect(() => rollCandidate(song, song.phrase, "4:4")).toThrow("区間内")
  expect(() => rollCandidate(song, song.phrase, "1:1")).toThrow("発音候補")
  song.master.events.splice(3, 1)
  expect(() => rollCandidate(song, song.phrase, "4:3")).toThrow("発音候補")
})
