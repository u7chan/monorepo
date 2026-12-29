import type { Child } from 'hono/jsx'
import { Fragment, useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import { Elapsed } from '../ui/elapsed'
import { Help } from '../ui/help'
import { CloseIcon, CopyIcon, DoneIcon, KeyIcon, PlusIcon, TrashIcon } from '../ui/icons'
import { shortenUrl } from '../ui/shorten-url'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  address,
  addingAt,
  addStep,
  checking,
  checkingSince,
  copied,
  copyStep,
  describeStep,
  flowDescription,
  keepsShots,
  openProgress,
  lastGroup,
  lastPicks,
  markLoginEnd,
  removing,
  runningNumber,
  select,
  showsLastTake,
  selected,
  stepProgress,
  steps,
  stepTitles,
  takeProgress,
  takesMidway,
  type Pick,
  type Progress,
  type Selection,
  type Step,
} from './editor-store'
import { PickedValues } from './picked-values'
import './step-list.css'
import { RemoveStepDialog } from './remove-step-dialog'
import { OpenSettings, StepSettings } from './step-settings'

function LoginBadge({ index, isShown }: { index: number; isShown: boolean }) {
  const badge = useRef<HTMLDivElement>(null)
  const wasShown = useRef(isShown)
  useEffect(() => {
    if (wasShown.current === isShown) return
    wasShown.current = isShown
    const next = isShown ? '.login-badge button' : '.head'
    badge.current
      ?.closest('.item')
      ?.querySelector<HTMLButtonElement>(next)
      ?.focus({ preventScroll: true })
  }, [isShown])
  return (
    <div class="login-badge" ref={badge} data-shown={String(isShown)}>
      <KeyIcon />
      ここまでがログイン
      <button
        type="button"
        title="ログインの印を外す"
        aria-label={`手順 ${index + 2} の「ここまでがログイン」を外す`}
        disabled={checking.value}
        onClick={() => markLoginEnd(index, false)}
      >
        <CloseIcon />
      </button>
    </div>
  )
}

function UrlSummary({ url }: { url: string }) {
  const { host, tail } = shortenUrl(url)
  return (
    <small class="url" title={url}>
      {host && <span class="host">{host}</span>}
      {tail.split(/(?<=\/)/).map((part, index) => (
        <Fragment key={index}>
          {part}
          <wbr />
        </Fragment>
      ))}
    </small>
  )
}

type ItemProps = {
  number: number
  selection: Selection
  title: string
  summary: string
  url?: string
  progress: Progress
  badge?: Child
  isNew?: boolean
  onCopy?: () => void
  onRemove?: () => void
  children: Child
}

function Item({
  number,
  selection,
  title,
  summary,
  url,
  progress,
  badge,
  isNew = false,
  onCopy,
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
          <span>{title}</span>
          {url ? <UrlSummary url={url} /> : <small>{summary}</small>}
        </span>
        <span class="progress" data-tone={progress.tone}>
          {progress.tone === 'done' && progress.text && <DoneIcon />}
          {progress.text}
          {isRunning && <Elapsed since={checkingSince.value} />}
        </span>
      </button>
      {onCopy && (
        <button
          type="button"
          class="tool copy"
          title="コピーして末尾に追加"
          aria-label={`手順 ${number}「${title}」をコピーして末尾に追加`}
          disabled={checking.value}
          onClick={onCopy}
        >
          <CopyIcon />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          class="tool remove"
          title="この手順を外す"
          aria-label={`手順 ${number}「${title}」を外す`}
          onClick={onRemove}
        >
          <TrashIcon />
        </button>
      )}
      {badge}
      {isSelected && (
        <div class="settings">
          <fieldset disabled={checking.value}>{children}</fieldset>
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

function FlowSettings() {
  return (
    <div class="flow-settings">
      <div class="name">
        <label for="flow-description">説明</label>
        <Help id="description-help" label="説明の使われ方">
          MCP で Agent に渡る、このフローの description です。Agent は <code>list_flows</code>{' '}
          で名前と説明を見て、実行するフローを選びます。「Agent に許可」したフローだけが対象です。
        </Help>
      </div>
      <textarea
        id="flow-description"
        class="field"
        rows={1}
        placeholder="Agent がフローを選ぶ手がかり"
        disabled={checking.value}
        value={flowDescription.value}
        onInput={(event: Event) => {
          flowDescription.value = (event.currentTarget as HTMLTextAreaElement).value
        }}
      />
      <label class="keeps-shots">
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
      <p id="shots-note">氏名なども写ります。失敗したときの画面は、オフでも残します</p>
    </div>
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
      <ol>
        <Item
          key="open"
          number={1}
          selection="open"
          title="ページを開く"
          summary="まだ入れていません"
          url={address.value.trim()}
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
          </Item>,
          <Connector key={`add-${step.id}`} index={index + 1} />,
        ])}
        {showsLastTake() && (
          <Item
            key="take"
            number={steps.value.length + 2}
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
          </Item>
        )}
      </ol>
      <FlowSettings />
      <RemoveStepDialog />
    </div>
  )
}
