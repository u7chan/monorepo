import { Button } from '../ui/button'
import { PlusIcon } from '../ui/icons'
import { useInitialFocus } from '../ui/use-initial-focus'
import { checking, openProgress, stepProgress, takeProgress } from './check-store'
import { FlowSettings } from './flow-settings'
import { PickedValues } from './picked-values'
import './step-list.css'
import { RemoveStepDialog } from './remove-step-dialog'
import { addStep, copied, copyStep, describeStep, removing } from './step-edits-store'
import { LoginBadge, StepItem } from './step-item'
import { OpenSettings, StepSettings } from './step-settings'
import {
  address,
  addingAt,
  lastGroup,
  lastPicks,
  showsLastTake,
  steps,
  stepTitles,
  takesMidway,
  type Pick,
  type Step,
} from './steps-store'

function AddMenu({ index }: { index: number }) {
  const first = useInitialFocus<HTMLButtonElement>()
  return (
    <div class="menu" role="group" aria-label="追加する手順">
      <button type="button" ref={first} onClick={() => addStep(index, 'click')}>
        押す
      </button>
      <button type="button" onClick={() => addStep(index, 'fill')}>
        入力する
      </button>
      <button type="button" onClick={() => addStep(index, 'goto')}>
        URL を開く
      </button>
      <button type="button" onClick={() => addStep(index, 'extract')}>
        値を取得
      </button>
      <Button
        look="quiet"
        onClick={() => {
          addingAt.value = null
        }}
      >
        やめる
      </Button>
    </div>
  )
}

function Connector({ index }: { index: number }) {
  return (
    <li class="connector">
      {addingAt.value === index ? (
        <AddMenu index={index} />
      ) : (
        <button
          type="button"
          class="add"
          disabled={checking.value}
          aria-label={`手順 ${index + 1} のあとに追加`}
          onClick={() => {
            addingAt.value = index
          }}
        >
          <PlusIcon />
          追加
        </button>
      )}
    </li>
  )
}

function summarize({ name, list }: Pick): string {
  const names = list && !list.plain ? list.cells.flatMap((cell) => cell.name || []) : []
  return `${name || '名前なし'}${names.length ? `（${names.join('、')}）` : ''}`
}

function summarizeAll(picks: Pick[], group?: string): string {
  const names = picks.map(summarize).join('、')
  return names && group !== undefined ? `${group.trim() || 'キーなし'}: ${names}` : names
}

function summarizeStep(step: Step): string {
  if (step.kind === 'extract') return summarizeAll(step.picks, step.group) || 'まだ選んでいません'
  return describeStep(step)
}

// 「URL を開く」は含めない: 見出しに移すと、URL の欄からフォーカスを奪う
function isNew({ kind, picks, target }: Step): boolean {
  if (kind === 'extract') return !picks.length
  return kind !== 'goto' && !target
}

export function StepList() {
  return (
    <div class="step-list" role="group" aria-label="手順">
      <ol data-swirl>
        <StepItem
          key="open"
          number={1}
          selection="open"
          title="ページを開く"
          summary="まだ入れていません"
          url={address.value.trim()}
          progress={openProgress()}
        >
          <OpenSettings />
        </StepItem>
        <Connector key="add-0" index={0} />
        {steps.value.flatMap((step, index) => [
          <StepItem
            key={step.id}
            number={index + 2}
            at={index}
            selection={step.id}
            title={stepTitles[step.kind]}
            summary={summarizeStep(step)}
            url={step.kind === 'goto' ? step.text.trim() : ''}
            progress={stepProgress(index)}
            badge={step.kind === 'click' && <LoginBadge index={index} isShown={!!step.endsLogin} />}
            isNew={step.id === copied.value || isNew(step)}
            onCopy={() => copyStep(step.id)}
            onRemove={() => {
              removing.value = step.id
            }}
          >
            <StepSettings step={step} index={index} />
          </StepItem>,
          <Connector key={`add-${step.id}`} index={index + 1} />,
        ])}
        {showsLastTake() && (
          <StepItem
            key="take"
            number={steps.value.length + 2}
            at={lastPicks.value.length ? steps.value.length : undefined}
            selection="take"
            title="値を取得"
            summary={
              summarizeAll(lastPicks.value, lastGroup.value) ||
              (takesMidway() ? 'ここでは取得しません' : 'まだ選んでいません')
            }
            progress={takeProgress()}
            onCopy={lastPicks.value.length ? () => copyStep('take') : undefined}
            onRemove={
              takesMidway()
                ? () => {
                    removing.value = 'take'
                  }
                : undefined
            }
          >
            <PickedValues />
          </StepItem>
        )}
      </ol>
      <FlowSettings />
      <RemoveStepDialog />
    </div>
  )
}
