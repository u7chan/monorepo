import type { Run, StepLog } from '../../shared/types'
import type { Credentials } from '../credentials/credentials'
import { describeSteps, type Flow } from '../flows/definition'
import type { LoginSession } from '../logins'
import type { createRecords } from './records'
import { runFlow, type RunFlowOptions } from './run-flow'
import { createMask } from './secrets'
import type { TakenShot } from './shots'

export class AlreadyRunningError extends Error {}

type Listener = (run: Run | null) => void

export function createRuns(
  records: ReturnType<typeof createRecords>,
  options: Omit<
    RunFlowOptions,
    'onStep' | 'onShot' | 'credentials' | 'login' | 'signal' | 'onSucceed'
  >,
) {
  const listeners = new Set<Listener>()
  let current: Run | null = null
  let stopping: AbortController | null = null

  function update(run: Run | null) {
    current = run
    for (const listener of listeners) listener(run)
  }

  async function run(
    { id: flowId, definition }: Flow,
    credentials: Credentials,
    id: string = crypto.randomUUID(),
    login: LoginSession | null = null,
  ): Promise<Run> {
    if (current) throw new AlreadyRunningError()
    const mask = createMask([...credentials.values()])
    const log: StepLog[] = []
    const shots = new Map<number, TakenShot>()
    let stepStartedAt = 0
    const endStep = () => {
      const last = log.at(-1)
      if (last) last.ms = Math.round(performance.now() - stepStartedAt)
    }
    const { signal } = (stopping = new AbortController())
    let running: Run = {
      id,
      flowId,
      steps: describeSteps(definition, mask),
      step: null,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      hasScreenshot: false,
      log,
    }
    update(running)
    try {
      const outcome = await runFlow(definition, {
        ...options,
        credentials,
        login,
        signal,
        onStep(step) {
          endStep()
          log.push({ ms: null, details: [] })
          stepStartedAt = performance.now()
          running = { ...running, step }
          update(running)
        },
        onDetail(text) {
          log.at(-1)?.details.push(text)
        },
        onSucceed() {
          stopping = null
        },
        onRestart() {
          log.length = 0
          shots.clear()
          running = { ...running, step: null }
          update(running)
        },
        ...(definition.screenshots && { onShot: (step, shot) => void shots.set(step, shot) }),
      })
      // 保存が終わるまで待たない: 結果はもう変わらないのに、中止を受け付けてしまう
      stopping = null
      endStep()
      const finishedAt = new Date().toISOString()
      const failed = outcome.status === 'failed'
      const succeeded = outcome.status === 'succeeded'
      const finished: Run = {
        ...running,
        log: log.map((entry, index) => {
          const { image: _, ...shot } = shots.get(index) ?? {}
          return 'marks' in shot ? { ...entry, shot } : entry
        }),
        status: outcome.status,
        finishedAt,
        error: failed ? outcome.error : null,
        hasScreenshot: failed && outcome.screenshot !== null,
      }
      const { lastSuccess } = await records.read(flowId)
      await records.save(
        flowId,
        {
          lastRun: finished,
          lastSuccess: succeeded ? { values: outcome.values, finishedAt } : lastSuccess,
        },
        failed ? outcome.screenshot : null,
        new Map([...shots].map(([step, { image }]) => [step, image])),
      )
      return finished
    } finally {
      update(null)
    }
  }

  function stop(id: string): boolean {
    if (current?.id !== id || !stopping) return false
    stopping.abort()
    return true
  }

  return {
    run,
    stop,
    current: () => current,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
