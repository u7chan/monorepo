import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import { picks, renamePick, togglePick, type Pick } from './editor-store'
import './picked-values.css'

function PickedValue({ pick: { source, name } }: { pick: Pick }) {
  const input = useInitialFocus()
  return (
    <div>
      <input
        ref={input}
        class="field"
        aria-label={`「${source.text}」の名前`}
        placeholder="名前"
        value={name}
        onInput={(event: Event) =>
          renamePick(source, (event.currentTarget as HTMLInputElement).value)
        }
      />
      <strong>{source.text}</strong>
      <Button look="quiet" onClick={() => togglePick(source)}>
        外す
      </Button>
    </div>
  )
}

export function PickedValues() {
  return (
    <fieldset class="picked-values">
      <legend>取得する値</legend>
      {picks.value.map((pick) => (
        <PickedValue key={pick.source.css} pick={pick} />
      ))}
    </fieldset>
  )
}
