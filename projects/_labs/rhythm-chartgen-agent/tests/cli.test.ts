import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLibrary } from "../../../rhythm-chartgen/simulator/src/server/library"
import { parseChart } from "../../../rhythm-chartgen/simulator/src/shared/contract"
import { blind } from "../src/blind"
import { main } from "../src/cli"
import type { Plan } from "@arrange/patterns/plan"
import type { Phrase } from "@arrange/tools/phrase"
import type { Report } from "@arrange/validator/validate"
import { BAR, every, planOf, songOf } from "./helpers"

let root: string
let folder: string
let output: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rhythm-chartgen-agent-"))
  folder = join(root, "Song")
  output = join(root, "out")
  await mkdir(folder)
  const { master, chart } = songOf([...every(120, "DFDFJKJK"), [BAR * 4, "D"]])
  const extra = {
    ...chart,
    generation: { ...chart.generation, engineVersion: "0" },
  }
  await Bun.write(join(folder, "audio.wav"), "これは音源の代わり")
  await Bun.write(join(folder, "master.json"), JSON.stringify(master))
  await Bun.write(join(folder, "expert.json"), JSON.stringify(extra))
  await Bun.write(
    join(folder, "easy.json"),
    JSON.stringify({ ...extra, difficulty: "easy" }),
  )
})

afterEach(() => rm(root, { recursive: true, force: true }))

async function run(...argv: string[]) {
  const out: string[] = []
  const errors: string[] = []
  const code = await main(
    argv,
    (text) => out.push(text),
    (text) => errors.push(text),
  )
  return { code, out: out.join("\n"), errors: errors.join("\n") }
}

async function save(name: string, data: unknown) {
  const path = join(root, name)
  await Bun.write(path, JSON.stringify(data))
  return path
}

async function snapshot(path: string) {
  const names = (await readdir(path)).toSorted()
  return Promise.all(
    names.map(async (name) => [name, await Bun.file(join(path, name)).text()]),
  )
}

const jack = (maxNotes: number): Plan =>
  planOf([{ pattern: "jack", start: "K", slots: [1, 3] }], {
    jackExceptions: [{ key: "K", slots: [1, 3], minGapMs: 100, maxNotes }],
  })

describe("export", () => {
  test("A は原本と同じ内容、B と M は EXPERT だけを変えて書き出す", async () => {
    const before = await snapshot(folder)
    const plan = await save("plan.json", jack(3))
    const result = await run(
      "export",
      folder,
      "--bars",
      "1-4",
      "-o",
      output,
      "--plan",
      plan,
    )
    expect(result).toMatchObject({ code: 0, errors: "" })
    expect(await snapshot(folder)).toEqual(before)
    expect((await readdir(join(output, "songs"))).toSorted()).toEqual([
      "Song 1-4 A",
      "Song 1-4 B",
      "Song 1-4 M",
    ])
    expect(await snapshot(join(output, "songs", "Song 1-4 A"))).toEqual(before)
    const original = await Bun.file(join(folder, "expert.json")).json()
    for (const method of ["B", "M"]) {
      const written = await snapshot(
        join(output, "songs", `Song 1-4 ${method}`),
      )
      const others = ([name]: string[]) => name !== "expert.json"
      expect(written.filter(others)).toEqual(before.filter(others))
      const chart = JSON.parse(
        written.find(([name]) => name === "expert.json")![1]!,
      )
      expect({ ...chart, notes: [] }).toEqual({ ...original, notes: [] })
      expect(chart.notes).not.toEqual(original.notes)
    }
  })

  test("記録の計画から同じ譜面を作り直せる", async () => {
    await run("export", folder, "--bars", "1-4", "-o", output)
    const record = await Bun.file(
      join(output, "records", "Song 1-4.json"),
    ).json()
    expect(record).toMatchObject({
      bars: [1, 4],
      jackGapMs: 160,
      source: {
        sha256: { "expert.json": expect.stringMatching(/^[0-9a-f]{64}$/) },
      },
      candidates: [
        {
          method: "A",
          folder: "songs/Song 1-4 A",
          plan: null,
          report: { ok: true },
        },
        {
          method: "B",
          folder: "songs/Song 1-4 B",
          conditions: { mirrorAfter: 4 },
          report: { ok: true },
        },
      ],
    })
    const plan = await save("again.json", record.candidates[1].plan)
    await run(
      "export",
      folder,
      "--bars",
      "1-4",
      "-o",
      output,
      "--plan",
      plan,
      "--name",
      "Again",
    )
    const chartOf = (song: string) =>
      Bun.file(join(output, "songs", song, "expert.json")).text()
    expect(await chartOf("Again 1-4 M")).toBe(await chartOf("Song 1-4 B"))
  })

  test("既存シミュレーターの曲一覧と譜面として読める", async () => {
    await run("export", folder, "--bars", "1-4", "-o", output)
    const library = createLibrary(join(output, "songs"))
    expect(await library.list()).toMatchObject([
      {
        id: "Song 1-4 A",
        audioFile: "audio.wav",
        noteCounts: { easy: 9, expert: 9 },
      },
      {
        id: "Song 1-4 B",
        audioFile: "audio.wav",
        noteCounts: { easy: 9, expert: 9 },
      },
    ])
    const file = await library.file("Song 1-4 B", "expert.json")
    expect(parseChart(await file!.json()).notes).toHaveLength(9)
  })

  test("違反した手動の候補は書き出さず、理由を記録する", async () => {
    const plan = await save("plan.json", jack(2))
    const { code, out } = await run(
      "export",
      folder,
      "--bars",
      "1-4",
      "-o",
      output,
      "--plan",
      plan,
    )
    expect(code).toBe(1)
    expect(out).toContain("jack-length")
    expect(await readdir(join(output, "songs"))).toHaveLength(2)
    const record = await Bun.file(
      join(output, "records", "Song 1-4.json"),
    ).json()
    expect(record.candidates[2]).toMatchObject({
      method: "M",
      folder: null,
      report: {
        ok: false,
        violations: [{ code: "jack-length", at: { slot: 3 } }],
      },
    })
  })

  test("既にある出力を上書きしない", async () => {
    await run("export", folder, "--bars", "1-4", "-o", output)
    const kept = join(output, "songs", "Song 1-4 B", "expert.json")
    await Bun.write(kept, "手で直した譜面")
    expect(
      await run("export", folder, "--bars", "1-4", "-o", output),
    ).toMatchObject({
      code: 2,
      errors: expect.stringContaining("上書きしません"),
    })
    expect(await Bun.file(kept).text()).toBe("手で直した譜面")
  })

  test("曲フォルダの中には、リンク越しでも書き出さない", async () => {
    const before = await snapshot(folder)
    const link = join(root, "link")
    await symlink(folder, link)
    for (const target of [folder, join(folder, "out"), join(link, "out")]) {
      expect(
        await run("export", folder, "--bars", "1-4", "-o", target),
      ).toMatchObject({
        code: 2,
        errors: expect.stringContaining("曲フォルダの中"),
      })
    }
    expect(await snapshot(folder)).toEqual(before)
  })

  test("途中で書き込めなくなったら、書きかけの曲を残さない", async () => {
    await mkdir(join(output, "records"), { recursive: true })
    await chmod(join(output, "records"), 0o555)
    const { code } = await run("export", folder, "--bars", "1-4", "-o", output)
    await chmod(join(output, "records"), 0o755)
    expect(code).toBe(2)
    expect(await readdir(join(output, "songs"))).toEqual([])
    expect((await readdir(output)).toSorted()).toEqual(["records", "songs"])
  })
})

describe("phrase / suggest / check", () => {
  test("phrase は曲名やパスを含まない JSON を返す", async () => {
    const { code, out } = await run("phrase", folder, "--bars", "1-4", "--json")
    expect(code).toBe(0)
    expect(out).not.toContain("Song")
    expect((JSON.parse(out) as Phrase).slots).toHaveLength(8)
    expect((await run("phrase", folder, "--bars", "1-4")).out).toContain(
      "1〜4 小節",
    )
  })

  test("suggest の計画は、そのまま check に合格する", async () => {
    const { out } = await run("suggest", folder, "--bars", "1-4")
    const plan = await save("plan.json", JSON.parse(out))
    expect((await run("check", folder, "--plan", plan)).code).toBe(0)
  })

  test("check は任意の譜面を検査し、縦連の例外を受け取れる", async () => {
    const chart = await Bun.file(join(folder, "expert.json")).json()
    chart.notes[2].lane = 1
    const candidate = await save("candidate.json", chart)
    const args = [
      "check",
      folder,
      "--bars",
      "1-4",
      "--chart",
      candidate,
      "--json",
    ]
    const rejected = await run(...args)
    expect(rejected.code).toBe(1)
    expect((JSON.parse(rejected.out) as Report).violations).toMatchObject([
      { code: "same-key-gap", gapMs: 120, limitMs: 160 },
      { code: "same-key-gap", gapMs: 120, limitMs: 160 },
    ])
    expect((await run(...args, "--exception", "F:1-3:120:3")).code).toBe(0)
  })

  test("指定の誤りは終了コード 2 と理由を返す", async () => {
    const plan = await save("plan.json", jack(3))
    const broken = join(root, "broken.json")
    await Bun.write(broken, "{")
    for (const [argv, message] of [
      [["unknown", folder], "知らないコマンド"],
      [["phrase"], "曲フォルダを 1 つ"],
      [["phrase", folder], "--bars"],
      [["phrase", folder, "--bars", "1〜4"], "9-16 の形"],
      [["phrase", folder, "--bars", "1-3"], "4〜8 小節"],
      [
        ["phrase", folder, "--bars", "1-4", "-o", output],
        "--output を使えません",
      ],
      [["phrase", join(root, "none"), "--bars", "1-4"], "開けません"],
      [["check", folder, "--bars", "1-4"], "--plan か --chart"],
      [["check", folder, "--plan", broken], "JSON として読めません"],
      [
        ["check", folder, "--plan", plan, "--exception", "F:2-4:100:3"],
        "jackExceptions",
      ],
      [["export", folder, "--bars", "1-4"], "-o"],
      [
        ["export", folder, "--bars", "2-5", "-o", output, "--plan", plan],
        "区間が違います",
      ],
      [
        ["export", folder, "--bars", "1-4", "-o", output, "--name", "../x"],
        "使えません",
      ],
    ] as [string[], string][]) {
      expect(await run(...argv)).toMatchObject({
        code: 2,
        errors: expect.stringContaining(message),
      })
    }
  })
})

test("compare でキー未設定時も A・B と未設定の記録を保存し、再実行で上書きしない", async () => {
  const args = [
    "compare",
    folder,
    "--bars",
    "1-4",
    "-o",
    output,
    "--effort",
    "None",
  ]
  const result = await Bun.$`OPENCODE_API_KEY="" bun src/cli.ts ${args}`
    .quiet()
    .nothrow()
  expect(result.exitCode).toBe(1)
  const record = await Bun.file(join(output, "records", "Song 1-4.json")).json()
  expect(record.runs.map((r: { effort: string }) => r.effort)).toEqual(
    Array(3).fill("none"),
  )
  expect(record.runs.map((r: { status: string }) => r.status)).toEqual(
    Array(3).fill("unconfigured"),
  )
  expect((await readdir(join(output, "songs"))).sort()).toEqual([
    "Song 1-4 A",
    "Song 1-4 B",
  ])
  expect(
    (await Bun.$`OPENCODE_API_KEY="" bun src/cli.ts ${args}`.quiet().nothrow())
      .exitCode,
  ).toBe(2)
})

describe("blind", () => {
  async function comparison() {
    expect(
      (await run("export", folder, "--bars", "1-4", "-o", output)).code,
    ).toBe(0)
    return join(output, "records", "Song 1-4.json")
  }
  test("試遊用コピーだけを削除でき、保存済みの候補からもう一度開ける", async () => {
    const path = await comparison()
    const before = await snapshot(folder)
    const trial = await blind([path], root)
    const [{ labels }] = await Bun.file(join(trial, "key.json")).json()
    const originalLabel = Object.keys(labels).find((k) => labels[k] === "A")!
    expect(Object.keys(labels).sort()).toEqual(["1-1", "1-2"])
    const songs = join(trial, "songs")
    const library = createLibrary(songs)
    expect((await library.list()).map((s) => s.id).sort()).toEqual([
      "1-1",
      "1-2",
    ])
    const notes = await Bun.file(join(trial, "notes.md")).text()
    expect(notes).toMatch(/1-[12] \/ 1-[12]/)
    expect(notes).not.toContain("Song")
    expect(await snapshot(join(songs, originalLabel))).toEqual(before)
    await library.remove(originalLabel)
    const again = await blind([path], root)
    expect(again).not.toBe(trial)
    expect(await snapshot(folder)).toEqual(before)
    expect(await snapshot(join(output, "songs", "Song 1-4 A"))).toEqual(before)
  })
  for (const missing of [null, "D"]) {
    test(
      missing
        ? "不成立の方式を飛び越えて比較しない"
        : "4ペアの8番号が重複せず対応表から比較関係を復元できる",
      async () => {
        const path = await comparison()
        const data = await Bun.file(path).json()
        const source = join(output, "songs", "Song 1-4 B")
        for (const method of ["C", "D", "E"]) {
          const dest = "songs/Song 1-4 " + method
          if (method !== missing) {
            await mkdir(join(output, dest))
            for (const file of await readdir(source))
              await Bun.write(
                join(output, dest, file),
                Bun.file(join(source, file)),
              )
          }
          data.candidates.push({
            ...data.candidates[1],
            method,
            folder: method === missing ? null : dest,
          })
        }
        await Bun.write(path, JSON.stringify(data))
        const trial = await blind([path, path], root)
        const notes = await Bun.file(join(trial, "notes.md")).text()
        const keys = await Bun.file(join(trial, "key.json")).json()
        const pairs = await Bun.file(join(trial, "pairs.json")).json()
        expect(pairs).toEqual(
          Array.from(notes.matchAll(/(\d+-\d+) \/ (\d+-\d+)/g), (m) => ({
            left: m[1],
            right: m[2],
            bars: [1, 4],
          })),
        )
        expect(keys).toHaveLength(2)
        const folders = await readdir(join(trial, "songs"))
        const expected = missing ? ["AB", "BC"] : ["AB", "BC", "CD", "DE"]
        expect(folders).toHaveLength(expected.length * 4)
        for (const [i, { labels }] of keys.entries()) {
          const rows = Array.from(
            notes.matchAll(/(\d+-\d+) \/ (\d+-\d+)/g),
            (m) => [m[1]!, m[2]!],
          ).filter(([left]) => left!.startsWith(i + 1 + "-"))
          expect(rows.flat().sort()).toEqual(Object.keys(labels).sort())
          expect(new Set(rows.flat()).size).toBe(expected.length * 2)
          expect(
            rows
              .map((pair) =>
                pair
                  .map((n) => labels[n])
                  .sort()
                  .join(""),
              )
              .sort(),
          ).toEqual(expected)
          for (const label of rows.flat()) {
            expect(folders).toContain(label)
            expect(await snapshot(join(trial, "songs", label))).toEqual(
              await snapshot(
                join(output, "songs", "Song 1-4 " + labels[label]),
              ),
            )
          }
        }
      },
    )
  }
  for (const file of ["audio.wav", "expert.json"]) {
    test(file + " が計画と違えば試遊用コピーを残さず原本を保つ", async () => {
      const path = await comparison()
      const before = await snapshot(folder)
      const names = await readdir(root)
      await Bun.write(
        join(output, "songs", "Song 1-4 B", file),
        file === "audio.wav" ? "変更" : Bun.file(join(folder, file)),
      )
      await expect(blind([path], root)).rejects.toThrow("一致しません")
      expect(await readdir(root)).toEqual(names)
      expect(await snapshot(folder)).toEqual(before)
    })
  }
})

test("roll は時刻と元イベントを残し、匿名の3組を作る前に再検査する", async () => {
  const before = await snapshot(folder)
  expect(
    await run("roll", folder, "--bars", "1-4", "--roll", "1:1", "-o", output),
  ).toMatchObject({ code: 0 })
  expect(await snapshot(folder)).toEqual(before)
  const path = join(output, "records", "Song 1-4.json")
  const record = await Bun.file(path).json()
  const changes = record.candidates[2].conditions.changes
  expect(changes).toHaveLength(8)
  expect(changes[1]).toMatchObject({
    tick: 120,
    timeMs: 120,
    before: [{ sourceEventIds: ["e0002"] }],
    after: [{ sourceEventIds: ["e0002"] }],
  })
  const dir = await blind([path], output)
  const [{ labels }] = await Bun.file(join(dir, "key.json")).json()
  const pairs: { left: string; right: string }[] = await Bun.file(
    join(dir, "pairs.json"),
  ).json()
  expect(Object.keys(labels)).toHaveLength(6)
  expect(
    pairs
      .map(({ left, right }) => [labels[left], labels[right]].sort().join(""))
      .sort(),
  ).toEqual(["AB", "AF", "BF"])
  changes[0].after[0].sourceEventIds = ["e0002"]
  await Bun.write(path, JSON.stringify(record))
  await expect(blind([path], output)).rejects.toThrow("記録と一致")
})

test("逆手の拍を含む指定を試遊時にも再現し、鍵の指定だけの改変を拒む", async () => {
  expect(
    await run(
      "roll",
      folder,
      "--bars",
      "1-4",
      "--roll",
      "1:1",
      "--keys",
      "DF+K",
      "-o",
      output,
    ),
  ).toMatchObject({ code: 0 })
  const path = join(output, "records", "Song 1-4.json")
  const record = await Bun.file(path).json()
  const conditions = record.candidates[2].conditions
  expect(conditions.keys).toBe("DF+K")
  await blind([path], output)
  conditions.keys = "JK+D"
  await Bun.write(path, JSON.stringify(record))
  await expect(blind([path], output)).rejects.toThrow("記録と一致")
})

test("balance はキー未設定でも固定反転の候補を再推論なしで試遊できる", async () => {
  const { chart, master } = songOf([
    ...every(240, "DFJK"),
    ...every(240, "DFJK", BAR / 2),
  ])
  await Bun.write(join(folder, "master.json"), JSON.stringify(master))
  await Bun.write(join(folder, "expert.json"), JSON.stringify(chart))
  const before = await snapshot(folder)
  const result =
    await Bun.$`OPENCODE_API_KEY="" bun src/cli.ts balance ${folder} --bars 1-4 -o ${output}`
      .quiet()
      .nothrow()
  expect(result.exitCode).toBe(1)
  const path = join(output, "records", "Song 1-4.json")
  const record = await Bun.file(path).json()
  expect(record.runs[0]).toMatchObject({
    method: "G",
    effort: "none",
    status: "unconfigured",
    calls: 0,
  })
  const trial = await blind([path], root)
  const [{ labels }] = await Bun.file(join(trial, "key.json")).json()
  expect(Object.values(labels).sort()).toEqual(["A", "B", "B", "R"])
  expect(await snapshot(folder)).toEqual(before)
})
