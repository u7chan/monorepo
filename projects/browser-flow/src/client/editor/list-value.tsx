import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  addingCell,
  isConfirmed,
  limitList,
  removeCell,
  removePick,
  renameCell,
  renamePick,
  shots,
  toggleAddingCell,
  type Pick,
} from './editor-store'
import './list-value.css'
import { listRows, type ListPick } from './picked-list'

const maxSamples = 3

const valueOf = (event: Event) => (event.currentTarget as HTMLInputElement).value

function Samples({ texts }: { texts: (string | null)[] }) {
  const rest = texts.length - maxSamples
  return (
    <div class="samples">
      {texts.slice(0, maxSamples).map((text, index) => (
        <span key={index}>
          {text === null ? <span class="none">なし</span> : <mark>{text}</mark>}
        </span>
      ))}
      {rest > 0 && <span class="none">ほか {rest} 件</span>}
    </div>
  )
}

export function ListValue({ pick, index }: { pick: Pick & ListPick; index: number }) {
  const input = useInitialFocus(!pick.name)
  const { cells, limit } = pick.list
  const rows = isConfirmed() ? listRows(pick, shots.value.at(-1)?.texts ?? []) : undefined
  const isSingle = cells.length === 1
  return (
    <div class="list-value" role="group" aria-label={`一覧「${pick.name || '名前なし'}」`}>
      <div class="head">
        <input
          ref={input}
          class="field"
          aria-label="一覧の名前"
          placeholder="一覧の名前"
          value={pick.name}
          onInput={(event: Event) => renamePick(index, valueOf(event))}
        />
        {rows === null ? (
          <span class="missing">取れません</span>
        ) : (
          <span class="count">一覧{rows && `（${rows.length} 件）`}</span>
        )}
        <Button look="quiet" onClick={() => removePick(index)}>
          外す
        </Button>
      </div>
      <ul class="cells">
        {cells.map((cell, at) => (
          <li class="cell" key={at}>
            <input
              class="field"
              aria-label={`${at + 1} つめの項目の名前`}
              placeholder={isSingle ? '項目の名前（省略できます）' : '項目の名前'}
              value={cell.name}
              onInput={(event: Event) => renameCell(index, at, valueOf(event))}
            />
            {rows && <Samples texts={rows.map((row) => row[at] ?? null)} />}
            {!isSingle && (
              <Button look="quiet" onClick={() => removeCell(index, at)}>
                外す
              </Button>
            )}
          </li>
        ))}
      </ul>
      <label class="limit">
        先頭から
        <input
          type="number"
          class="field"
          min="1"
          placeholder="全部"
          value={limit ?? ''}
          onInput={(event: Event) => limitList(index, valueOf(event))}
        />
        件まで
      </label>
      {isConfirmed() && (
        <span class="add-cell">
          <Button look="outline" onClick={() => toggleAddingCell(index)}>
            {addingCell.value === index ? '項目の追加を終える' : '項目を追加'}
          </Button>
        </span>
      )}
    </div>
  )
}
