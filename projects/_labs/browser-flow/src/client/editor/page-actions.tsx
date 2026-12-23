import { describeAction, describeTarget } from '../../shared/describe'
import type { PageAction } from '../../shared/types'
import { Button } from '../ui/button'
import {
  actions,
  actionsChanged,
  openingPage,
  removeAction,
  reopenPage,
  rewriteAction,
} from './editor-store'
import './page-actions.css'

function ActionItem({ action, index }: { action: PageAction; index: number }) {
  const label = `${describeTarget(action.target)}に入力する文字`
  return (
    <li>
      {action.kind === 'fill' ? (
        <label>
          {label}
          <input
            class="field"
            value={action.text}
            onInput={(event: Event) =>
              rewriteAction(index, (event.currentTarget as HTMLInputElement).value)
            }
          />
        </label>
      ) : (
        <span>{describeAction(action)}</span>
      )}
      <Button look="quiet" onClick={() => removeAction(index)}>
        外す
      </Button>
    </li>
  )
}

export function PageActions() {
  return (
    <fieldset class="page-actions" disabled={openingPage.value}>
      <legend>値を取る前の操作</legend>
      <ol>
        {actions.value.map((action, index) => (
          <ActionItem key={index} action={action} index={index} />
        ))}
      </ol>
      {actionsChanged() && (
        <Button look="outline" onClick={() => void reopenPage()}>
          開き直して確かめる
        </Button>
      )}
    </fieldset>
  )
}
