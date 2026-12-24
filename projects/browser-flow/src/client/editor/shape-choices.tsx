import { Choices } from './choices'
import { isConfirmed, reshapePick, shownTexts, sourceOf, type Pick } from './editor-store'
import { listOptions } from './picked-list'

export function ShapeChoices({ pick, index }: { pick: Pick; index: number }) {
  const source = isConfirmed() ? sourceOf(pick) : undefined
  const options = source ? listOptions(source, shownTexts()) : []
  if (!options.length) return null
  return (
    <Choices
      label="取得する範囲"
      choices={[
        { label: '1 つだけ', isChosen: !pick.list, choose: () => reshapePick(index, null) },
        ...options.map((option) => ({
          label: `並び ${option.count} 件`,
          isChosen: !!pick.list && pick.css === option.css,
          choose: () => reshapePick(index, option),
        })),
      ]}
    />
  )
}
