import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  editingFlow,
  page,
  picks,
  removePick,
  renamePick,
  repicking,
  startRepicking,
  type Pick,
} from './editor-store'
import './picked-values.css'

function PickedValue({ pick: { name, text }, index }: { pick: Pick; index: number }) {
  const input = useInitialFocus(!name)
  const choosing = repicking.value === index
  return (
    <div>
      <input
        ref={input}
        class="field"
        aria-label={text ? `「${text}」の名前` : '値の名前'}
        placeholder="名前"
        value={name}
        onInput={(event: Event) =>
          renamePick(index, (event.currentTarget as HTMLInputElement).value)
        }
      />
      {text === null ? (
        <span class="missing">開いた時点では取れません</span>
      ) : (
        text && (
          <span class="text">
            <mark>{text}</mark>
          </span>
        )
      )}
      <span class="actions">
        {editingFlow.value && page.value && (
          <Button
            look="quiet"
            onClick={() => {
              if (choosing) repicking.value = null
              else startRepicking(index)
            }}
          >
            {choosing ? 'やめる' : '選び直す'}
          </Button>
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
    <fieldset class="picked-values">
      <legend>取得する値</legend>
      {picks.value.map((pick, index) => (
        <PickedValue key={index} pick={pick} index={index} />
      ))}
    </fieldset>
  )
}
