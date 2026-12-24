import type { RowValue } from '../../shared/types'
import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import { Choices } from './choices'
import {
  isConfirmed,
  limitList,
  removeCell,
  removePick,
  renameCell,
  renamePick,
  shownTexts,
  toggleMany,
  type Pick,
} from './editor-store'
import './list-value.css'
import { listRows, otherCell, type ListPick } from './picked-list'
import { ShapeChoices } from './shape-choices'

type ListProps = { pick: Pick & ListPick; index: number }

const valueOf = (event: Event) => (event.currentTarget as HTMLInputElement).value

const sampleOf = (values: RowValue[]) => values.map((value) => [value].flat()[0]).find(Boolean)

function CellName({ index, at, name }: { index: number; at: number; name: string }) {
  const input = useInitialFocus(!name)
  return (
    <input
      ref={input}
      class="field"
      aria-label={`${at + 1} つめの項目の名前`}
      placeholder="項目の名前"
      value={name}
      onInput={(event: Event) => renameCell(index, at, valueOf(event))}
    />
  )
}

function Cell({ pick, index, at, rows }: ListProps & { at: number; rows?: RowValue[][] | null }) {
  const { cells } = pick.list
  const cell = cells[at]!
  const isAlone = cells.length === 1
  const sample = rows && sampleOf(rows.map((row) => row[at] ?? null))
  const toggle = () => toggleMany(index, at)
  const canToggle = isConfirmed() && otherCell(pick, at, shownTexts()) !== undefined
  return (
    <li class="cell">
      {(!isAlone || cell.name) && <CellName index={index} at={at} name={cell.name} />}
      <span class="sample">{sample && <mark>{sample}</mark>}</span>
      {!isAlone && (
        <Button look="quiet" onClick={() => removeCell(index, at)}>
          外す
        </Button>
      )}
      {canToggle && (
        <span class="many">
          <Choices
            label="行の中で取得する数"
            choices={[
              { label: '行に 1 つ', isChosen: !cell.many, choose: toggle },
              { label: '行の中を全部', isChosen: !!cell.many, choose: toggle },
            ]}
          />
        </span>
      )}
    </li>
  )
}

export function ListValue({ pick, index }: ListProps) {
  const input = useInitialFocus(!pick.name)
  const { cells, limit } = pick.list
  const rows = isConfirmed() ? listRows(pick, shownTexts()) : undefined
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
      {cells.length === 1 && <ShapeChoices pick={pick} index={index} />}
      <ul class="cells">
        {cells.map((_, at) => (
          <Cell key={at} pick={pick} index={index} at={at} rows={rows} />
        ))}
      </ul>
      {rows && <p class="hint">写真で行の中の文字を選ぶと、項目が増えます</p>}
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
    </div>
  )
}
