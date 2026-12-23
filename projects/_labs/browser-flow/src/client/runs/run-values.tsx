import type { Values } from '../../shared/types'
import './run-values.css'

const longTextLength = 24

export function RunValues({ values, fresh }: { values: Values; fresh: boolean }) {
  return (
    <dl class="run-values">
      {Object.entries(values).map(([name, value]) => {
        const text = typeof value === 'number' ? value.toLocaleString('ja-JP') : value
        return (
          <div key={name} data-long={String(text.length > longTextLength)}>
            <dt>{name}</dt>
            <dd>{fresh ? <mark>{text}</mark> : text}</dd>
          </div>
        )
      })}
    </dl>
  )
}
