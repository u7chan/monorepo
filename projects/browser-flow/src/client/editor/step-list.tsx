import type { Child } from 'hono/jsx'
import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import { PlusIcon } from '../ui/icons'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  address,
  addingAt,
  addStep,
  checking,
  describeStep,
  flowDescription,
  keepsShots,
  openProgress,
  lastPicks,
  removeStep,
  runningNumber,
  select,
  selected,
  stepProgress,
  steps,
  takeProgress,
  takesMidway,
  type Pick,
  type Progress,
  type Selection,
  type Step,
} from './editor-store'
import { PickedValues } from './picked-values'
import './step-list.css'
import { OpenSettings, StepSettings } from './step-settings'

type ItemProps = {
  number: number
  selection: Selection
  title: string
  summary: string
  progress: Progress
  isNew?: boolean
  onRemove?: () => void
  children: Child
}

function Item({
  number,
  selection,
  title,
  summary,
  progress,
  isNew = false,
  onRemove,
  children,
}: ItemProps) {
  const isSelected = selected.value === selection
  const isRunning = runningNumber() === number
  const head = useInitialFocus<HTMLButtonElement>(isNew)
  const wasChecking = useRef(false)
  useEffect(() => {
    const isFinished = wasChecking.current && !checking.value
    wasChecking.current = checking.value
    if (isRunning || (isFinished && isSelected)) head.current?.scrollIntoView({ block: 'nearest' })
  }, [isRunning, checking.value])
  return (
    <li class="item" data-active={String(checking.value ? isRunning : isSelected)}>
      <button
        type="button"
        class="head"
        ref={head}
        aria-expanded={String(isSelected)}
        onClick={() => select(selection)}
      >
        <span class="number">{number}</span>
        <span class="title">
          {title}
          <small>{summary}</small>
        </span>
        <span class="progress" data-tone={progress.tone}>
          {progress.text}
        </span>
      </button>
      {isSelected && (
        <div class="settings">
          <fieldset disabled={checking.value}>{children}</fieldset>
          {onRemove && (
            <Button look="quiet" onClick={onRemove}>
              この手順を外す
            </Button>
          )}
        </div>
      )}
    </li>
  )
}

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

function DescriptionSetting() {
  return (
    <div class="description-setting">
      <label for="flow-description">説明</label>
      <textarea
        id="flow-description"
        class="field"
        rows={3}
        disabled={checking.value}
        aria-describedby="description-note"
        value={flowDescription.value}
        onInput={(event: Event) => {
          flowDescription.value = (event.currentTarget as HTMLTextAreaElement).value
        }}
      />
      <p id="description-note">
        何を取得するフローかを書きます。Agent は、名前と説明を見てフローを選びます
      </p>
    </div>
  )
}

function ShotsSetting() {
  return (
    <div class="shots-setting">
      <label>
        <input
          type="checkbox"
          checked={keepsShots.value}
          disabled={checking.value}
          aria-describedby="shots-note"
          onChange={(event: Event) => {
            keepsShots.value = (event.currentTarget as HTMLInputElement).checked
          }}
        />
        実行した画面を残す
      </label>
      <p id="shots-note">
        最新の 1
        回分を手順ごとに残します。氏名などが写ることがあります。オフでも、失敗したときの画面は残します
      </p>
    </div>
  )
}

function summarize({ name, list }: Pick): string {
  const names = list && !list.plain ? list.cells.flatMap((cell) => cell.name || []) : []
  return `${name || '名前なし'}${names.length ? `（${names.join('、')}）` : ''}`
}

const titles: Record<Step['kind'], string> = {
  click: '押す',
  fill: '入力する',
  extract: '値を取得',
}

const summarizeAll = (picks: Pick[]) => picks.map(summarize).join('、')

function summarizeStep(step: Step): string {
  if (step.kind === 'extract') return summarizeAll(step.picks) || 'まだ選んでいません'
  return `${describeStep(step)}${step.endsLogin ? '（ここまでがログイン）' : ''}`
}

export function StepList() {
  return (
    <div class="step-list" role="group" aria-label="手順">
      <ol>
        <Item
          key="open"
          number={1}
          selection="open"
          title="ページを開く"
          summary={address.value || 'まだ入れていません'}
          progress={openProgress()}
        >
          <OpenSettings />
        </Item>
        <Connector key="add-0" index={0} />
        {steps.value.flatMap((step, index) => [
          <Item
            key={step.id}
            number={index + 2}
            selection={step.id}
            title={titles[step.kind]}
            summary={summarizeStep(step)}
            progress={stepProgress(index)}
            isNew={step.kind === 'extract' ? !step.picks.length : !step.target}
            onRemove={() => removeStep(index)}
          >
            <StepSettings step={step} index={index} />
          </Item>,
          <Connector key={`add-${step.id}`} index={index + 1} />,
        ])}
        <Item
          key="take"
          number={steps.value.length + 2}
          selection="take"
          title="値を取得"
          summary={
            summarizeAll(lastPicks.value) ||
            (takesMidway() ? 'ここでは取得しません' : 'まだ選んでいません')
          }
          progress={takeProgress()}
        >
          <PickedValues />
        </Item>
      </ol>
      <DescriptionSetting />
      <ShotsSetting />
    </div>
  )
}
