import {
  group,
  isListPick,
  isPickable,
  picks,
  shownTexts,
  takesMidway,
  type Pick,
} from './editor-store'
import { listRows, type ListPick } from './picked-list'
import './result-preview.css'

const maxRows = 2

const nameOf = (name: string, index: number) => name.trim() || `（名前なし ${index + 1}）`

function listSample(pick: Pick & ListPick) {
  const rows = listRows(pick, shownTexts())
  if (!rows) return null
  const { cells, plain } = pick.list
  if (!cells.length) return []
  const samples = rows
    .slice(0, maxRows)
    .map((row) =>
      plain
        ? row[0]
        : Object.fromEntries(cells.map((cell, at) => [nameOf(cell.name, at), row[at]])),
    )
  const rest = rows.length - maxRows
  return rest > 0 ? [...samples, `…ほか ${rest} 件`] : samples
}

export function ResultPreview() {
  const isTaken = picks.value.every((pick) => isListPick(pick) || pick.text !== undefined)
  if (!isPickable() || !picks.value.length || !isTaken) return null
  const title = takesMidway() ? 'この手順で返す値' : '返す JSON'
  const sample = Object.fromEntries(
    picks.value.map((pick, index) => [
      nameOf(pick.name, index),
      isListPick(pick) ? listSample(pick) : (pick.text ?? null),
    ]),
  )
  const key = group.value
  const result = key === undefined ? sample : { [key.trim() || '（キーなし）']: sample }
  return (
    <section class="result-preview" aria-label={title}>
      <h2>{title}</h2>
      <pre>{JSON.stringify(result, null, 2)}</pre>
    </section>
  )
}
