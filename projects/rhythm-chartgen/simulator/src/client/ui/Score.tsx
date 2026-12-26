import { accuracy, type Judgement } from "../game/session"
import { player } from "../player"
import { settings } from "../settings"
import { formatSigned } from "./format"

const JUDGEMENTS: Judgement[] = ["perfect", "great", "good", "miss"]
const ENOUGH_SAMPLES = 10

export function Score() {
  const tally = player.tally.value
  const rate = tally && accuracy(tally)
  return (
    <section class="score" aria-label="成績">
      <p class="rate">
        {settings.auto.value ? (
          "自動演奏"
        ) : rate === undefined ? (
          <b aria-label="未プレイ">–</b>
        ) : (
          <>
            <b>{(rate * 100).toFixed(2)}</b>%
          </>
        )}
      </p>
      <dl>
        {JUDGEMENTS.map((judgement) => (
          <div key={judgement} class={judgement}>
            <dt>{judgement.toUpperCase()}</dt>
            <dd>{tally?.counts[judgement] ?? 0}</dd>
          </div>
        ))}
        <div>
          <dt>最大コンボ</dt>
          <dd>{tally?.maxCombo ?? 0}</dd>
        </div>
      </dl>
      <Timing />
    </section>
  )
}

function Timing() {
  const tally = player.tally.value
  if (settings.auto.value || !tally) return null
  const hits = tally.counts.perfect + tally.counts.great + tally.counts.good
  const average = hits > 0 ? tally.errorSum / hits : 0
  return (
    <div class="timing">
      <p>
        FAST {tally.fast} ・ SLOW {tally.slow} ・ 平均{" "}
        {formatSigned(average, 1)} ms
      </p>
      <button
        type="button"
        disabled={hits < ENOUGH_SAMPLES}
        onClick={() => {
          const next = Math.round(settings.offset.value + average)
          settings.offset.value = Math.min(Math.max(next, -200), 200)
          player.restart()
        }}
      >
        平均のずれを判定タイミングに反映
      </button>
    </div>
  )
}
