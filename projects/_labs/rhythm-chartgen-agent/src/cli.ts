import { alternatingPlan, balanceOptions } from "@arrange/patterns/balance"
import { rollCandidate } from "@arrange/roll"
import { parseArgs } from "node:util"
import { type Key, KEYS } from "@arrange/keys"
import { DEFAULT_CONDITIONS, planAutomatically } from "@arrange/patterns/auto"
import { type JackException, parsePlan } from "@arrange/patterns/plan"
import { InputError } from "@arrange/shape"
import { describePhrase, describeReport } from "./text"
import { parseChart } from "@arrange/tools/contract"
import { evaluatePlan } from "@arrange/tools/evaluate"
import { formatJson, readJson } from "./tools/json"
import { type BarRange, extractPhrase } from "@arrange/tools/phrase"
import {
  type Candidate,
  checkOutput,
  exportComparison,
  loadSong,
} from "./tools/song"
import { validate } from "@arrange/validator/validate"

const USAGE = `使い方: bun src/cli.ts <コマンド> <曲フォルダ> [オプション]

  phrase   --bars 9-16 [--json]                        区間の打鍵と前後の鍵を表示する
  suggest  --bars 9-16                                 方式 B の計画を JSON で表示する
  check    --plan plan.json [--json]                   計画を展開して検査する
  check    --bars 9-16 --chart candidate.json [--exception F:4-6:100:3] [--json]
                                                       譜面 JSON を元譜面と比べて検査する
  roll     --bars 5-8 --roll 8:3 [--keys DF|DJ|DK|FJ|FK|JK|JK+D|JK+F|DF+J|DF+K] -o 出力先 [--name 名前]   A・B・F を比較する（16分8打）
  balance  --bars 5-8 -o 出力先 [--name 名前] [--effort none|low|high|max]  A・B・R・G を比較する（外部 API 使用）
  compare  --bars 9-16 -o 出力先 [--name 名前] [--effort none|low|high|max]  A〜E を比較する（外部 API 使用）
  export   --bars 9-16 -o 出力先 [--plan plan.json] [--name 名前]
                                                       A・B（と手動の M）を別フォルダに書き出す

区間は 4〜8 小節。--exception は キー:番号の範囲:最短間隔 ms:最大打数 で、繰り返し指定できます。
終了コード: 0 成功 / 1 候補に違反がある / 2 入力や指定の誤り`

const OPTIONS = {
  keys: { type: "string" },
  roll: { type: "string" },
  effort: { type: "string" },
  bars: { type: "string" },
  plan: { type: "string" },
  chart: { type: "string" },
  exception: { type: "string", multiple: true },
  output: { type: "string", short: "o" },
  name: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const

type OptionName = keyof typeof OPTIONS

const ALLOWED: Record<string, readonly OptionName[]> = {
  phrase: ["bars", "json"],
  suggest: ["bars"],
  check: ["bars", "plan", "chart", "exception", "json"],
  roll: ["bars", "roll", "keys", "output", "name"],
  balance: ["bars", "output", "name", "effort"],
  compare: ["bars", "output", "name", "effort"],
  export: ["bars", "plan", "output", "name"],
}

export async function main(
  argv: string[],
  print: (text: string) => void = console.log,
  printError: (text: string) => void = console.error,
): Promise<number> {
  try {
    return await run(argv, print)
  } catch (error) {
    if (error instanceof InputError) {
      printError(`エラー: ${error.message}`)
      return 2
    }
    const { code, message } = error as NodeJS.ErrnoException
    if (code === undefined) throw error
    printError(`エラー: ファイルを扱えません（${message}）`)
    return 2
  }
}

async function run(argv: string[], print: (text: string) => void) {
  const { values, positionals } = readArguments(argv)
  if (values.help || argv.length === 0) {
    print(USAGE)
    return 0
  }
  const [command = "", folder, ...rest] = positionals
  const allowed = ALLOWED[command]
  if (!allowed) throw new InputError(`知らないコマンドです: ${command}`)
  if (!folder || rest.length > 0) {
    throw new InputError("曲フォルダを 1 つ指定してください")
  }
  const unused = (Object.keys(values) as OptionName[]).find(
    (name) => !allowed.includes(name),
  )
  if (unused) throw new InputError(`${command} では --${unused} を使えません`)

  const plan =
    values.plan === undefined
      ? undefined
      : parsePlan(await readJson(values.plan), values.plan)
  const bars = values.bars === undefined ? plan?.bars : parseBars(values.bars)
  if (!bars) throw new InputError("--bars で区間を指定してください（例: 9-16）")

  const song = await loadSong(folder)
  const original = song.chart
  const phrase = extractPhrase(song, bars)

  switch (command) {
    case "phrase":
      print(values.json ? formatJson(phrase) : describePhrase(phrase))
      return 0

    case "suggest":
      print(formatJson(planAutomatically(original, phrase)))
      return 0

    case "check": {
      if ((plan === undefined) === (values.chart === undefined)) {
        throw new InputError(
          "--plan か --chart のどちらか 1 つを指定してください",
        )
      }
      if (plan && values.exception) {
        throw new InputError(
          "--plan の例外は計画の jackExceptions に書いてください",
        )
      }
      const report = plan
        ? evaluatePlan(original, phrase, plan).report
        : validate({
            original,
            candidate: parseChart(await readJson(values.chart!), values.chart),
            phrase,
            exceptions: (values.exception ?? []).map(parseException),
          })
      print(values.json ? formatJson(report) : describeReport("候補", report))
      return report.ok ? 0 : 1
    }

    default: {
      if (values.output === undefined) {
        throw new InputError("-o で出力先を指定してください")
      }
      const automatic = planAutomatically(original, phrase)
      const candidates: Candidate[] = [
        {
          method: "A",
          plan: null,
          chart: original,
          report: validate({ original, candidate: original, phrase }),
        },
        {
          method: "B",
          plan: automatic,
          conditions: DEFAULT_CONDITIONS,
          ...evaluatePlan(original, phrase, automatic),
        },
      ]
      if (plan) {
        candidates.push({
          method: "M",
          plan,
          ...evaluatePlan(original, phrase, plan),
        })
      }
      if (command === "roll")
        candidates.push(rollCandidate(song, phrase, values.roll, values.keys))
      const runs = []
      if (command === "compare" || command === "balance") {
        const groups =
          command === "balance" ? balanceOptions(phrase, automatic) : undefined
        if (groups) {
          const rule = alternatingPlan(phrase, groups)
          candidates.push({
            method: "R",
            plan: rule,
            conditions: { groups },
            ...evaluatePlan(original, phrase, rule),
          })
        }
        const methods = groups ? (["G"] as const) : (["C", "D", "E"] as const)
        await checkOutput(
          song,
          phrase,
          [...candidates.map((c) => c.method), ...methods].map((method) => ({
            method,
          })),
          values.output,
          values.name,
        )
        const { runModel, parseEffort } = await import("./model/run")
        const effort = parseEffort(
          values.effort ?? (groups ? "none" : undefined),
        )
        print("Effort: " + effort)
        const driver = process.env.OPENCODE_API_KEY?.trim()
          ? (await import("./model/pi")).piDriver
          : null
        const controller = new AbortController()
        const interrupt = () => controller.abort()
        process.on("SIGINT", interrupt)
        try {
          for (const method of methods) {
            const { record, candidate } = await runModel(
              method,
              original,
              phrase,
              driver,
              controller.signal,
              effort,
              groups,
            )
            runs.push(record)
            if (candidate) candidates.push(candidate)
            print(method + " " + record.status + " (" + record.calls + " 回)")
            if (controller.signal.aborted) break
          }
        } finally {
          process.off("SIGINT", interrupt)
        }
      }
      const { songs, record } = await exportComparison(
        song,
        phrase,
        candidates,
        { output: values.output, name: values.name, runs },
      )
      for (const [index, { method, folder: written }] of songs.entries()) {
        print(describeReport(method, candidates[index]!.report))
        print(written ? `  → ${written}` : "  → 書き出していません")
      }
      print(`記録: ${record}`)
      return runs.every((r) => r.status === "accepted") &&
        candidates.every(({ report }) => report.ok)
        ? 0
        : 1
    }
  }
}

function readArguments(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    throw new InputError((error as Error).message)
  }
}

function parseBars(text: string): BarRange {
  const match = /^(\d+)-(\d+)$/.exec(text)
  if (!match)
    throw new InputError(`--bars は 9-16 の形で指定してください: ${text}`)
  return [Number(match[1]), Number(match[2])]
}

function parseException(text: string): JackException {
  const match = /^([A-Z]):(\d+)-(\d+):(\d+(?:\.\d+)?):(\d+)$/.exec(text)
  const [, key, first, last, minGapMs, maxNotes] = match ?? []
  if (
    !match ||
    !KEYS.includes(key as Key) ||
    Number(maxNotes) < 2 ||
    Number(minGapMs) <= 0
  ) {
    throw new InputError(
      `--exception は F:4-6:100:3 の形で指定してください（2 打以上）: ${text}`,
    )
  }
  return {
    key: key as Key,
    slots: [Number(first), Number(last)],
    minGapMs: Number(minGapMs),
    maxNotes: Number(maxNotes),
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
