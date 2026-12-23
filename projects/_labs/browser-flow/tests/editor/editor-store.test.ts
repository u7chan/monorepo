import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  actions,
  address,
  editorError,
  flowName,
  openEditor,
  openPage,
  operate,
  page,
  picks,
  pickText,
  removeAction,
  reopenPage,
  saveProblem,
} from '../../src/client/editor/editor-store'
import type { PageAction, PageView } from '../../src/shared/types'

type PageRequest = { url: string; actions: PageAction[]; saved: string[] }

const realFetch = globalThis.fetch
const place = { x: 0, y: 0, width: 10, height: 10 }
const button = { kind: 'click', name: '並べ替え', css: 'button', ...place } as const
let requests: PageRequest[]

function answer({ url, actions: operated, saved }: PageRequest): Response {
  if (url.includes('broken')) return Response.json({ error: '開けません' }, { status: 502 })
  const view: PageView = {
    title: url,
    shots: [
      {
        width: 100,
        height: 100,
        cropped: false,
        settled: true,
        image: '',
        texts: [],
        controls: [],
      },
    ],
    actions: operated,
    stopped: null,
    saved: saved.map((css) => ({ css, text: '1円' })),
  }
  return Response.json(view)
}

beforeEach(async () => {
  requests = []
  globalThis.fetch = (async (_: unknown, init: RequestInit) => {
    const request = JSON.parse(init.body as string) as PageRequest
    requests.push(request)
    return answer(request)
  }) as unknown as typeof fetch
  openEditor()
  address.value = 'https://example.com/a'
  await openPage()
  await operate(button)
  pickText({ css: 'p', text: '1円', ...place })
  requests = []
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('編集画面の状態', () => {
  it('操作を変えたあとは、開き直すまで、古い写真からの操作を送らない', async () => {
    removeAction(0)
    await operate(button)
    expect(requests).toEqual([])
    expect(saveProblem()).toContain('開き直して')
    await reopenPage()
    await operate(button)
    expect(requests.map((request) => request.actions.length)).toEqual([0, 1])
  })

  it('新しい URL を開けなければ、選んだ値、操作、名前を残す', async () => {
    address.value = 'https://example.com/broken'
    await openPage()
    expect(editorError.value).toBe('開けません')
    expect([actions.value.length, picks.value.length, flowName.value]).toEqual([
      1,
      1,
      'https://example.com/a',
    ])
    expect(saveProblem()).not.toBe('')
  })

  it('新しい URL を開けたら、前のページの値、操作、名前を引き継がない', async () => {
    address.value = 'https://example.com/b'
    await openPage()
    expect(requests).toEqual([{ url: 'https://example.com/b', actions: [], saved: [] }])
    expect([actions.value, picks.value, flowName.value]).toEqual([[], [], 'https://example.com/b'])
  })

  it('開き直すときは、書きかけの URL ではなく、いまのページを開く', async () => {
    address.value = 'https://example.com/broken'
    removeAction(0)
    await reopenPage()
    expect(requests).toMatchObject([{ url: 'https://example.com/a', actions: [], saved: ['p'] }])
    expect(page.value).not.toBeNull()
    expect(picks.value).toHaveLength(1)
  })
})
