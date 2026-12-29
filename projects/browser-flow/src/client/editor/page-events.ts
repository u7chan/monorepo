import type { PageEvent } from '../../shared/types'

export async function* readPageEvents(
  response: Pick<Response, 'ok' | 'json' | 'body'>,
): AsyncGenerator<PageEvent> {
  if (!response.ok) {
    yield (await response.json()) as PageEvent
    return
  }
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      const lines = (rest + decoder.decode(value, { stream: true })).split('\n')
      rest = lines.pop()!
      for (const line of lines) yield JSON.parse(line) as PageEvent
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
