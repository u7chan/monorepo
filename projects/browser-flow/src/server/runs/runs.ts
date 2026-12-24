import type { Run, StepLog } from '../../shared/types'
import type { Credentials } from '../credentials/credentials'
import { describeStep, type Flow } from '../flows/definition'
import type { createRecords } from './records'
import { runFlow, type RunFlowOptions } from './run-flow'
import { flowMask } from './secrets'
import type { TakenShot } from './shots'

export class AlreadyRunningError extends Error {}

type Listener = (run: Run | null) => void

export function createRuns(
  records: ReturnType<typeof createRecords>,
  options: Omit<RunFlowOptions, 'onStep' | 'onShot' | 'credentials'>,
) {
  const listeners = new Set<Listener>()
  let current: Run | null = null

  function update(run: Run | null) {
    current = run
    for (const listener of listeners) listener(run)
  }

  async function run(
    flow: Flow,
    credentials: Credentials,
    id: string = crypto.randomUUID(),
  ): Promise<Run> {
    if (current) throw new AlreadyRunningError()
    const mask = flowMask(flow, options.secrets, credentials)
    const log: StepLog[] = []
    const shots = new Map<number, TakenShot>()
    let stepStartedAt = 0
    const endStep = () => {
      const last = log.at(-1)
      if (last) last.ms = Math.round(performance.now() - stepStartedAt)
    }
    let running: Run = {
      id,
      flowId: flow.id,
      steps: flow.steps.map((step) => describeStep(step, mask)),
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
      const outcome = await runFlow(flow, {
        ...options,
        credentials,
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
        ...(flow.screenshots && { onShot: (step, shot) => void shots.set(step, shot) }),
      })
      endStep()
      const finishedAt = new Date().toISOString()
      const failed = outcome.status === 'failed'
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
      const { lastSuccess } = await records.read(flow.id)
      await records.save(
        flow.id,
        {
          lastRun: finished,
          lastSuccess: failed ? lastSuccess : { values: outcome.values, finishedAt },
        },
        failed ? outcome.screenshot : null,
        new Map([...shots].map(([step, { image }]) => [step, image])),
      )
      return finished
    } finally {
      update(null)
    }
  }

  return {
    run,
    current: () => current,
    subscribe(listener: Listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
