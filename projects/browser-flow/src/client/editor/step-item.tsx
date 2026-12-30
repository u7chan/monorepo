import type { Child } from 'hono/jsx'
import { Fragment, useEffect, useRef } from 'hono/jsx/dom'
import { Elapsed } from '../ui/elapsed'
import { CloseIcon, CopyIcon, DoneIcon, KeyIcon, TrashIcon } from '../ui/icons'
import { SortHandle } from '../ui/sort-handle'
import { shortenUrl } from '../ui/shorten-url'
import { useInitialFocus } from '../ui/use-initial-focus'
import { checking, checkingSince, runningNumber, type Progress } from './check-store'
import { markLoginEnd, moveStep, sortableCount } from './step-edits-store'
import { select, selected, type Selection } from './steps-store'

export function LoginBadge({ index, isShown }: { index: number; isShown: boolean }) {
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
  at?: number
  onCopy?: () => void
  onRemove?: () => void
  children: Child
}

export function StepItem({
  number,
  selection,
  title,
  summary,
  url,
  progress,
  badge,
  isNew = false,
  at,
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
    <li
      class="item"
      data-sortable={at === undefined ? undefined : ''}
      data-active={String(checking.value ? isRunning : isSelected)}
    >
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
      {at !== undefined && sortableCount() > 1 && (
        <SortHandle
          label={`手順 ${number}「${title}」`}
          at={at}
          count={sortableCount()}
          disabled={checking.value}
          move={(to) => moveStep(at, to)}
        />
      )}
      {onCopy && (
        <button
          type="button"
          class="tool copy"
          title="コピーして直後に追加"
          aria-label={`手順 ${number}「${title}」をコピーして直後に追加`}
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
