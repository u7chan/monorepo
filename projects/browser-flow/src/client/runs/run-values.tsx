import type { Values } from '../../shared/types'
import { CopyBlock } from '../ui/copy-block'

export function RunValues({ values, fileName }: { values: Values; fileName: string }) {
  return <CopyBlock title="JSON" text={JSON.stringify(values, null, 2)} fileName={fileName} />
}
