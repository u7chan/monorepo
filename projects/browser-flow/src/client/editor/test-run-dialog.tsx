import { useEffect, useRef } from 'hono/jsx/dom'
import { RunValues } from '../runs/run-values'
import { valuesFileName } from '../runs/values-file-name'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { Elapsed } from '../ui/elapsed'
import { Spinner } from '../ui/spinner'
import './test-run-dialog.css'
import { flowName } from './editor-store'
import {
  closeTest,
  startTest,
  summarizeLists,
  testRun,
  type ListSummary,
  type TestRun,
} from './test-run-store'

function describeList({ name, count, missing }: ListSummary): string {
  const empty = missing.map((item) => `${item.name ? `${item.name} が` : ''}空: ${item.count} 件`)
  return [`${name}: ${count} 件`, ...empty].join('、')
}

function Result({ run }: { run: TestRun }) {
  if (run.state === 'running')
    return (
      <p>
        <Spinner /> 実際のサイトで実行しています
        <Elapsed since={run.since} />
      </p>
    )
  if (run.state === 'failed') return <Alert>{run.error}</Alert>
  return (
    <>
      <p>{(run.ms / 1000).toFixed(1)} 秒で取得しました。この結果とフローは、まだ保存していません</p>
      <ul>
        {summarizeLists(run.values).map((list) => (
          <li key={list.name}>{describeList(list)}</li>
        ))}
      </ul>
      <div class="values">
        <RunValues
          values={run.values}
          fileName={valuesFileName(flowName.value, new Date().toISOString())}
        />
      </div>
    </>
  )
}

export function TestRunDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const run = testRun.value
  const isOpen = run !== null
  useEffect(() => {
    if (isOpen) dialog.current?.showModal()
    else dialog.current?.close()
  }, [isOpen])
  useEffect(() => closeTest, [])
  return (
    <dialog
      ref={dialog}
      class="test-run-dialog"
      aria-labelledby="test-run-title"
      onClose={closeTest}
    >
      <h2 id="test-run-title">実行テスト</h2>
      <div class="result" role="status">
        {run && <Result run={run} />}
      </div>
      <div class="buttons">
        <Button look="outline" disabled={run?.state === 'running'} onClick={() => void startTest()}>
          もう一度実行
        </Button>
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          {run?.state === 'running' ? '中止' : '閉じる'}
        </Button>
      </div>
    </dialog>
  )
}
