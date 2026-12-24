import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  isConfirmed,
  isListPick,
  picks,
  removePick,
  renamePick,
  repicking,
  take,
  taking,
  toggleRepicking,
  type Pick,
} from './editor-store'
import { Choices } from '../ui/choices'
import { ListValue } from './list-value'
import './picked-values.css'
import { ResultPreview } from './result-preview'

function TakenText({ text }: { text: Pick['text'] }) {
  if (text === undefined) return null
  if (text === null) return <span class="missing">取れません</span>
  return (
    <span class="text">
      <mark>{text}</mark>
    </span>
  )
}

function PickedValue({ pick, index }: { pick: Pick; index: number }) {
  const { name, text } = pick
  const input = useInitialFocus(!name)
  const choosing = repicking.value === index
  const taken = isConfirmed() ? text : undefined
  return (
    <div class="value">
      <input
        ref={input}
        class="field"
        aria-label={taken ? `「${taken}」の名前` : '値の名前'}
        placeholder="名前"
        value={name}
        onInput={(event: Event) =>
          renamePick(index, (event.currentTarget as HTMLInputElement).value)
        }
      />
      <TakenText text={taken} />
      <span class="actions">
        {isConfirmed() && (
          <span class="repick">
            <Button look="quiet" onClick={() => toggleRepicking(index)}>
              {choosing ? 'やめる' : '選び直す'}
            </Button>
          </span>
        )}
        <Button look="quiet" onClick={() => removePick(index)}>
          外す
        </Button>
      </span>
    </div>
  )
}

function TakingChoices() {
  const isValue = taking.value.kind === 'value'
  return (
    <div class="taking">
      <Choices
        label="取得するもの"
        choices={[
          { label: '1 つの値', isChosen: isValue, choose: () => take({ kind: 'value' }) },
          {
            label: '一覧',
            isChosen: !isValue,
            choose: () => take({ kind: 'range', pick: null }),
          },
        ]}
      />
      <p>{takingHint()}</p>
    </div>
  )
}

function takingHint(): string {
  if (taking.value.kind === 'value') return '写真の文字を選ぶと、ここに加わります'
  return taking.value.kind === 'range'
    ? '① 写真で、1 件分の枠を選びます'
    : '② 枠の中で、取得する文字を選びます'
}

export function PickedValues() {
  return (
    <div class="picked-values">
      {isConfirmed() && <TakingChoices />}
      {picks.value.map((pick, index) =>
        isListPick(pick) ? (
          <ListValue key={index} pick={pick} index={index} />
        ) : (
          <PickedValue key={index} pick={pick} index={index} />
        ),
      )}
      {!isConfirmed() && !picks.value.length && (
        <p>画面を出したあと、写真の文字を選ぶと、ここに加わります</p>
      )}
      <ResultPreview />
    </div>
  )
}
