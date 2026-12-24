import type { Values } from '../../shared/types'
import { CopyBlock } from '../ui/copy-block'

export function RunValues({ values }: { values: Values }) {
  return <CopyBlock title="JSON" text={JSON.stringify(values, null, 2)} />
}
