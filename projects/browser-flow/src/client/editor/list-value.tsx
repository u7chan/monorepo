import type { RowValue } from '../../shared/types'
import { Button } from '../ui/button'
import { PlusIcon } from '../ui/icons'
import { SortHandle } from '../ui/sort-handle'
import { useInitialFocus } from '../ui/use-initial-focus'
import { Choices } from '../ui/choices'
import {
  isPickable,
  nextRange,
  limitList,
  moveCell,
  movePick,
  picks,
  removeCell,
  removePick,
  renameCell,
  renamePick,
  requireCell,
  resizeRange,
  setPlain,
  shownTexts,
  skipRows,
  take,
  taking,
  toggleMany,
  type Pick,
} from './editor-store'
import './list-value.css'
import { listRows, otherCell, type ListPick } from './picked-list'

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
  const { cells, plain } = pick.list
  const cell = cells[at]!
  const sample = rows && sampleOf(rows.map((row) => row[at] ?? null))
  const toggle = () => toggleMany(index, at)
  const canToggle = isPickable() && otherCell(pick, at, shownTexts()) !== undefined
  return (
    <li class="cell" data-sortable>
      {!plain && (
        <div class="named">
          {cells.length > 1 && (
            <SortHandle
              label={`項目「${cell.name || '名前なし'}」`}
              at={at}
              count={cells.length}
              move={(to) => moveCell(index, at, to)}
            />
          )}
          <CellName index={index} at={at} name={cell.name} />
        </div>
      )}
      <span class="sample">{sample && <mark>{sample}</mark>}</span>
      <Button look="quiet" onClick={() => removeCell(index, at)}>
        外す
      </Button>
      {canToggle && (
        <span class="many">
          <Choices
            label="1 件の中で取得する数"
            choices={[
              { label: '1 件に 1 つ', isChosen: !cell.many, choose: toggle },
              { label: '全部（配列）', isChosen: !!cell.many, choose: toggle },
            ]}
          />
        </span>
      )}
    </li>
  )
}

function RangeActions({ index }: { index: number }) {
  return (
    <div class="range" role="group" aria-label="1 件の範囲">
      <span>1 件の範囲</span>
      <Button look="quiet" disabled={!nextRange(index, 1)} onClick={() => resizeRange(index, 1)}>
        広げる
      </Button>
      <Button look="quiet" disabled={!nextRange(index, -1)} onClick={() => resizeRange(index, -1)}>
        狭める
      </Button>
      <Button look="quiet" onClick={() => take({ kind: 'range', pick: index })}>
        選び直す
      </Button>
    </div>
  )
}

function AddCell({ index, hasCells }: { index: number; hasCells: boolean }) {
  const current = taking.value
  const isActive = current.kind === 'cells' && current.pick === index
  const next = hasCells ? '次の項目' : '最初の項目'
  return (
    <button
      type="button"
      class="add-cell"
      aria-pressed={String(isActive)}
      onClick={() => take({ kind: 'cells', pick: index })}
    >
      <PlusIcon />
      {isActive ? `写真の枠の中で、${next}を選んでください` : `写真で${next}を選ぶ`}
    </button>
  )
}

export function ListValue({ pick, index }: ListProps) {
  const input = useInitialFocus(!pick.name)
  const { cells, skip, limit, plain } = pick.list
  const isActive = taking.value.kind === 'cells' && taking.value.pick === index
  const rows = isPickable() ? listRows(pick, shownTexts()) : undefined
  return (
    <div
      class="list-value"
      role="group"
      aria-label={`一覧「${pick.name || '名前なし'}」`}
      data-sortable
    >
      <div class="head">
        <div class="named">
          {picks.value.length > 1 && (
            <SortHandle
              label={`一覧「${pick.name || '名前なし'}」`}
              at={index}
              count={picks.value.length}
              move={(to) => movePick(index, to)}
            />
          )}
          <input
            ref={input}
            class="field"
            aria-label="一覧の名前"
            placeholder="一覧の名前"
            value={pick.name}
            onInput={(event: Event) => renamePick(index, valueOf(event))}
          />
        </div>
        {rows === null ? (
          <span class="missing">取れません</span>
        ) : (
          <span class="count">一覧{rows && `（${rows.length} 件）`}</span>
        )}
        <Button look="quiet" onClick={() => removePick(index)}>
          外す
        </Button>
      </div>
      {isPickable() && isActive && <RangeActions index={index} />}
      <Choices
        label="1 件の形"
        choices={[
          { label: 'オブジェクト', isChosen: !plain, choose: () => setPlain(index, false) },
          {
            label: '文字だけ',
            isChosen: !!plain,
            disabled: cells.length > 1,
            choose: () => setPlain(index, true),
          },
        ]}
      />
      {cells.length > 0 && (
        <ul class="cells">
          {cells.map((_, at) => (
            <Cell key={at} pick={pick} index={index} at={at} rows={rows} />
          ))}
        </ul>
      )}
      {isPickable() && <AddCell index={index} hasCells={cells.length > 0} />}
      <label class="limit">
        先頭の
        <input
          type="number"
          class="field"
          min="0"
          placeholder="0"
          value={skip ?? ''}
          onInput={(event: Event) => skipRows(index, valueOf(event))}
        />
        件を飛ばす
      </label>
      {cells.length > 0 && (
        <label class="limit">
          飛ばす条件
          <select
            class="field"
            value={String(cells.findIndex(({ required }) => required))}
            onChange={(event: Event) => {
              const at = Number((event.currentTarget as HTMLSelectElement).value)
              requireCell(index, at < 0 ? null : at)
            }}
          >
            <option value="-1">なし</option>
            {cells.map((cell, at) => (
              <option key={at} value={String(at)}>
                {plain ? '文字' : `「${cell.name || `項目 ${at + 1}`}」`}がない件
              </option>
            ))}
          </select>
        </label>
      )}
      <label class="limit">
        {skip || cells.some(({ required }) => required) ? '残りの先頭から' : '先頭から'}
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
