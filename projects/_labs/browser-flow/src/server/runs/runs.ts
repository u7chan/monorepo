import type { Run } from '../../shared/types'
import { describeStep, type Flow } from '../flows/definition'
import type { createRecords } from './records'
import { runFlow, type RunFlowOptions } from './run-flow'

export class AlreadyRunningError extends Error {}

type Listener = (run: Run | null) => void

export function createRuns(
  records: ReturnType<typeof createRecords>,
  options: Omit<RunFlowOptions, 'onStep'>,
) {
  const listeners = new Set<Listener>()
  let current: Run | null = null

  function update(run: Run | null) {
    current = run
    for (const listener of listeners) listener(run)
  }

  async function run(flow: Flow): Promise<Run> {
    if (current) throw new AlreadyRunningError()
    let running: Run = {
      flowId: flow.id,
      steps: flow.steps.map(describeStep),
      step: null,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      hasScreenshot: false,
    }
    update(running)
    try {
      const outcome = await runFlow(flow, {
        ...options,
        onStep(step) {
          running = { ...running, step }
          update(running)
        },
      })
      const finishedAt = new Date().toISOString()
      const failed = outcome.status === 'failed'
      const finished: Run = {
        ...running,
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
