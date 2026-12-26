import { expect, test } from "bun:test"
import { rollCandidate } from "@arrange/roll"
import { handOf } from "@arrange/keys"
import { validate } from "@arrange/validator/validate"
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

test("接続に余裕があれば内側を含む6組で8打を交互に叩ける", () => {
  const song = example("")
  for (const pair of ["DF", "DJ", "DK", "FJ", "FK", "JK"]) {
    const { chart } = rollCandidate(song, song.phrase, "4:3", pair)
    expect(
      chart.notes
        .slice(3)
        .map((n) => "DFJK"[n.lane])
        .join(""),
    ).toBe(pair.repeat(4))
  }
})

test("終端の衝突を避けて開始指を反転し、指定外の鍵では代用しない", () => {
  const song = example()
  const trial = (pair: string) => rollCandidate(song, song.phrase, "4:3", pair)
  expect(
    trial("DF")
      .chart.notes.slice(3, -2)
      .map((n) => "DFJK"[n.lane])
      .join(""),
  ).toBe("FDFDFDFD")
  expect(() => trial("FJ")).toThrow("同鍵間隔")
  expect(() => trial("JJ")).toThrow("--keys")
  expect(() => trial("JK+J")).toThrow("逆の手")
  expect(() => trial("DK+F")).toThrow("逆の手")
})

test("右手の8連打に左手の表拍だけを添え、同じ発音を参照する", () => {
  const song = example()
  const { chart, report } = rollCandidate(song, song.phrase, "4:3", "JK+D")
  const notes = chart.notes.slice(3, -2)
  expect(notes.map((n) => "DFJK"[n.lane]).join("")).toBe("DJKJKDJKJK")
  expect(notes.filter((n) => n.lane === 0).map((n) => n.tick)).toEqual([
    first,
    first + 480,
  ])
  for (const n of notes)
    expect(n.sourceEventIds).toEqual([
      song.master.events.find((e) => e.tick === n.tick)!.id,
    ])
  expect(report.load.candidate.hands.right?.longestRun.hits).toBe(10)
})
