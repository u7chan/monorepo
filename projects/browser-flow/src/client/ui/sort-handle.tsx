import { GripIcon } from './icons'
import './sort-handle.css'
import { moveByKey, startDrag, type Move } from './sorting'

type SortHandleProps = { label: string; at: number; count: number; move: Move; disabled?: boolean }

export function SortHandle({ label, at, count, move, disabled = false }: SortHandleProps) {
  return (
    <button
      type="button"
      class="sort-handle"
      disabled={disabled}
      aria-label={`${label}を並び替え（${count} 件中 ${at + 1} 番目。上下キーでも動かせます）`}
      onPointerDown={(event: PointerEvent) => startDrag(event, move)}
      onKeyDown={(event: KeyboardEvent) => moveByKey(event, move)}
    >
      <GripIcon />
    </button>
  )
}
