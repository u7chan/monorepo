import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import { isConfirmed, picks, removePick, renamePick, repicking, type Pick } from './editor-store'
import './picked-values.css'

function TakenText({ text }: { text: Pick['text'] }) {
  if (text === undefined) return null
  if (text === null) return <span class="missing">取れません</span>
  return (
    <span class="text">
      <mark>{text}</mark>
    </span>
  )
}

function PickedValue({ pick: { name, text }, index }: { pick: Pick; index: number }) {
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
            <Button
              look="quiet"
              onClick={() => {
                repicking.value = choosing ? null : index
              }}
            >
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

export function PickedValues() {
  return (
    <div class="picked-values">
      {picks.value.map((pick, index) => (
        <PickedValue key={index} pick={pick} index={index} />
      ))}
      {!picks.value.length && <p>画面を出したあと、写真の文字を選ぶと、ここに加わります</p>}
    </div>
  )
}
