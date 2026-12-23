import type { FlowRecord } from '../../shared/types'
import { formatDateTime } from '../ui/date-time'
import './run-values.css'

export function RunValues({ result }: { result: FlowRecord['lastSuccess'] }) {
  if (!result)
    return (
      <div class="run-values">
        <p>まだ取得していません</p>
      </div>
    )
  return (
    <div class="run-values">
      <dl>
        {Object.entries(result.values).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{typeof value === 'number' ? value.toLocaleString('ja-JP') : value}</dd>
          </div>
        ))}
      </dl>
      <p>{formatDateTime(result.finishedAt)} に取得</p>
    </div>
  )
}
