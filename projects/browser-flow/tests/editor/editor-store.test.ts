import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { effect } from 'hono/jsx/signal'
import {
  addStep,
  changeAddress,
  changeInput,
  chooseControl,
  hasLoginEnd,
  markLoginEnd,
  setLoginRetry,
  copyStep,
  moveStep,
  removeStep,
  removing,
  confirmRemoval,
  rewriteStep,
} from '../../src/client/editor/step-edits-store'
import {
  cancelCheck,
  check,
  checking,
  checkingText,
  liveShot,
  openProgress,
  preview,
  stepProgress,
  takeProgress,
} from '../../src/client/editor/check-store'
import {
  group,
  isPickable,
  lastPicks,
  oldPhoto,
  isListPick,
  take,
  taking,
  editorError,
  isConfirmed,
  picks,
  showsLastTake,
  select,
  selected,
  shots,
  shownShot,
  steps,
  stopped,
} from '../../src/client/editor/steps-store'
import {
  repeatedNames,
  sameGroupSteps,
  flowDescription,
  flowName,
  keepsShots,
  editedFlow,
} from '../../src/client/editor/flow-content'
import {
  limitList,
  renameCell,
  chooseRange,
  nextRange,
  resizeRange,
  setPlain,
  toggleFolded,
  toggleMany,
  pickText,
  removeCell,
  moveCell,
  movePick,
  requireCell,
  skipRows,
  framedRows,
  removePick,
  renamePick,
} from '../../src/client/editor/picks-store'
import {
  closeEditor,
  currentEdit,
  draftWarning,
  editorAlerts,
  isDraftSaved,
  losesResult,
  openEditor,
  saveDraft,
  saveFlow,
  saveProblem,
} from '../../src/client/editor/editor-store'
import { stacked, suggestedSpots } from '../../src/client/editor/list-range'
import { cellAt, listRows } from '../../src/client/editor/picked-list'
import { flowList } from '../../src/client/flows/flows-store'
import { eventLine, readView, respondView } from '../helpers'
import type {
  Draft,
  DraftContent,
  FlowSummary,
  PageAction,
  PageShot,
  PageText,
  PageView,
  Run,
} from '../../src/shared/types'

type PageRequest = {
  fresh?: boolean
  id: string | null
  url: string
  actions: PageAction[]
  saved: string[]
  lists: {
    css: string
    limit: number | null
    cells: { css: string; many: boolean; required?: true }[]
  }[]
}

const url = 'https://example.com/a'
const realFetch = globalThis.fetch
const place = { x: 0, y: 0, width: 10, height: 10 }
const button = {
  kind: 'click',
  name: '絞り込む',
  css: 'css:light=button',
  password: false,
  ...place,
} as const
const input = { ...button, kind: 'fill', name: '品名', css: 'css:light=input', y: 20 } as const
const price = { css: 'p', text: '1円', rows: [], ...place }
let requests: PageRequest[]
let stopAt: number | null

function shot(name: string): PageShot {
  return {
    width: 100,
    height: 100,
    cropped: false,
    settled: true,
    image: name,
    texts: [],
    groups: [],
    controls: [button, input],
    chosen: null,
  }
}

function answer({ url, actions, saved, lists }: PageRequest): Response {
  if (url.includes('broken')) return Response.json({ error: '開けません' }, { status: 502 })
  const done = actions.slice(0, stopAt ?? actions.length)
  const isStopped = done.length < actions.length
  const view: PageView = {
    title: `${url} の題名`,
    shots: [...done, null].map((_, index) => shot(`${index}`)),
    actions: done,
    stopped: isStopped ? '止まりました' : null,
    midway: done.flatMap((action) =>
      action.kind === 'extract'
        ? [{ saved: action.fields.map(({ css }) => ({ css, text: '途中' })), lists: [] }]
        : [],
    ),
    saved: isStopped ? [] : saved.map((css) => ({ css, text: '1円' })),
    lists: isStopped ? [] : lists.map(() => [['1円'], ['2円']]),
  }
  return respondView(view)
}

function savedFlow(): FlowSummary {
  const actions: PageAction[] = [
    { kind: 'fill', target: { by: 'role', role: 'textbox', name: '品名' }, text: 'トマト' },
    { kind: 'click', target: { by: 'role', role: 'button', name: '絞り込む' } },
  ]
  return {
    id: 'saved',
    name: '価格',
    description: '',
    fields: ['価格'],
    origin: 'https://example.com',
    credentials: [],
    missingCredentials: [],
    agentAllowed: false,
    keepsLogin: false,
    lastRun: null,
    lastSuccess: null,
    definition: {
      url,
      name: '価格',
      description: '',
      actions,
      fields: [{ name: '価格', css: 'p' }],
      screenshots: true,
    },
  }
}

beforeEach(() => {
  requests = []
  stopAt = null
  globalThis.fetch = (async (_: unknown, init: RequestInit) => {
    const request = JSON.parse(init.body as string) as PageRequest
    requests.push(request)
    return answer(request)
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('写真の候補の重なり', () => {
  const at = (text: string, size: number, image?: true): PageText => ({
    ...price,
    text,
    image,
    width: size,
    height: size,
  })

  it('同じ要素の文字より画像を手前に、背景の画像は文字より奥に置く', () => {
    const order = (texts: PageText[]) => stacked(texts).map(({ text }) => text)
    expect(order([at('文字', 50), at('アイコン', 20, true)])).toEqual(['文字', 'アイコン'])
    expect(order([at('文字', 50), at('背景', 90, true)])).toEqual(['背景', '文字'])
  })
})

describe('途中で URL を開く手順', () => {
  it('正しい URL を入れるまで送らず、入れて確かめると保存できる', async () => {
    openEditor()
    changeAddress(url)
    addStep(0, 'goto')
    expect(stepProgress(0).text).toBe('URL を入力')
    rewriteStep(0, 'file:///a')
    expect(stepProgress(0).text).toBe('URL を直す')
    await check()
    expect(requests.at(-1)?.actions).toEqual([])
    rewriteStep(0, ' https://example.com/b ')
    await check()
    expect(requests.at(-1)?.actions).toEqual([{ kind: 'goto', url: 'https://example.com/b' }])
    select('take')
    pickText(price)
    renamePick(0, '価格')
    expect(saveProblem()).toBe('')
  })

  it('保存した URL を編集画面に戻し、変えたら確かめ直させる', () => {
    const flow = savedFlow()
    flow.definition.actions = [{ kind: 'goto', url: 'https://example.com/b' }]
    openEditor(flow)
    expect(steps.value[0]?.text).toBe('https://example.com/b')
    expect(editedFlow()).toEqual(flow.definition)
    expect(saveProblem()).toBe('')
    rewriteStep(0, 'https://example.com/c')
    expect(saveProblem()).toContain('確かめると')
  })
})

describe('フローを新しく作る', () => {
  beforeEach(async () => {
    openEditor()
    changeAddress(url)
    await check()
  })

  it('開いて、押すものと値を選び、確かめると保存できる', async () => {
    addStep(0, 'click')
    chooseControl(button)
    expect(saveProblem()).toContain('確かめると')
    await check()
    expect(requests.at(-1)?.actions).toEqual([
      { kind: 'click', target: { by: 'css', css: button.css } },
    ])
    select('take')
    pickText(price)
    expect(saveProblem()).toContain('名前')
    renamePick(0, '価格')
    expect(saveProblem()).toBe('')
  })

  it('ページの題名をフローの名前にし、自分で付けた名前は変えない', async () => {
    expect(flowName.value).toBe(`${url} の題名`)
    changeAddress('https://example.com/b')
    await check()
    expect(flowName.value).toBe('https://example.com/b の題名')
    flowName.value = '自分の名前'
    changeAddress(url)
    await check()
    expect(flowName.value).toBe('自分の名前')
  })

  it('設定の終わっていない手順があれば、その手前までを確かめて、その手順を選ぶ', async () => {
    addStep(0, 'click')
    chooseControl(button)
    addStep(1, 'fill')
    const [, unset] = steps.value
    select('take')
    await check()
    expect(requests.at(-1)).toMatchObject({ actions: [{ kind: 'click' }], saved: [] })
    expect(selected.value).toBe(unset!.id)
    expect(shownShot()?.image).toBe('1')
    expect(saveProblem()).toBe('手順 3 の設定が終わっていません')
  })

  it('開けなければ、書きかけの手順と値を残す', async () => {
    pickText(price)
    addStep(0, 'click')
    chooseControl(button)
    changeAddress('https://example.com/broken')
    await check()
    expect(editorError.value).toBe('開けません')
    expect([steps.value.length, picks.value.length, shots.value.length]).toEqual([1, 1, 0])
  })
})

describe('手順を並び替える', () => {
  const kinds = () => steps.value.map(({ kind }) => kind)

  it('順番を変えると、変えたところから確かめ直させ、選んでいる手順は変わらない', async () => {
    openEditor(savedFlow())
    await check()
    const { id } = steps.value[0]!
    select(id)
    moveStep(0, 1)
    expect(kinds()).toEqual(['click', 'fill'])
    expect([selected.value, shots.value.length]).toEqual([id, 1])
    expect(saveProblem()).toContain('確かめると')
    await check()
    expect(requests.at(-1)?.actions.map(({ kind }) => kind)).toEqual(['click', 'fill'])
    expect(saveProblem()).toBe('')
  })

  it('元の順番に戻せば、確かめずに保存できる', () => {
    openEditor(savedFlow())
    moveStep(0, 1)
    moveStep(1, 0)
    expect(saveProblem()).toBe('')
  })

  it('最後の取得を前に動かすと、別のページを読むので確かめ直させる', () => {
    openEditor(savedFlow())
    select('take')
    moveStep(2, 0)
    expect(kinds()).toEqual(['extract', 'fill', 'click'])
    expect([selected.value, lastPicks.value]).toEqual([steps.value[0]!.id, []])
    expect(picks.value.map(({ name }) => name)).toEqual(['価格'])
    expect(saveProblem()).toContain('確かめると')
  })

  describe('同じ場所を 2 つのページで読むとき', () => {
    beforeEach(() => {
      const flow = savedFlow()
      flow.definition.actions = [
        { kind: 'extract', fields: [{ name: '見出し A', css: 'h1' }] },
        { kind: 'goto', url: 'https://example.com/b' },
      ]
      flow.definition.fields = [{ name: '見出し B', css: 'h1' }]
      openEditor(flow)
    })

    it('取得を別のページへ動かすと確かめ直させ、戻せば保存できる', () => {
      moveStep(2, 1)
      expect(saveProblem()).toContain('確かめると')
      moveStep(1, 2)
      expect(saveProblem()).toBe('')
    })

    it('動かしたあとに名前を変えても、確かめ直させる', () => {
      moveStep(2, 1)
      select(steps.value[1]!.id)
      renamePick(0, '別の名前')
      expect(saveProblem()).toContain('確かめると')
    })

    it('2 つの取得を入れ替えても、確かめ直させる', () => {
      moveStep(2, 0)
      moveStep(1, 2)
      expect(steps.value.map(({ picks }) => picks[0]?.name)).toEqual([
        '見出し B',
        undefined,
        '見出し A',
      ])
      expect(saveProblem()).toContain('確かめると')
    })

    it('コピーした取得を別のページへ動かしても、確かめ直させる', () => {
      copyStep('take')
      renamePick(0, 'コピー')
      moveStep(3, 0)
      expect(saveProblem()).toContain('確かめると')
    })

    it('名前を変えるだけなら、確かめずに保存できる', () => {
      select('take')
      renamePick(0, '別の名前')
      expect(saveProblem()).toBe('')
    })
  })

  describe('同じ枠の一覧から、ページごとに違う項目を読むとき', () => {
    const listOf = (name: string, ...cells: string[]) => ({
      name,
      css: 'li',
      list: { limit: null, cells: cells.map((css) => ({ name: css, css })) },
    })

    beforeEach(() => {
      const flow = savedFlow()
      flow.definition.actions = [
        { kind: 'extract', fields: [listOf('A', '.name', '.price')] },
        { kind: 'goto', url: 'https://example.com/b' },
      ]
      flow.definition.fields = [listOf('B', '.name', '.stock')]
      openEditor(flow)
    })

    function swapAndRename() {
      moveStep(2, 0)
      moveStep(1, 2)
      for (const index of [0, 2]) {
        select(steps.value[index]!.id)
        renamePick(0, `新しい名前 ${index}`)
      }
    }

    it('入れ替えて両方の名前を変えても、確かめ直させる', () => {
      swapAndRename()
      expect(saveProblem()).toContain('確かめると')
    })

    it('入れ替えて名前を変え、項目を外しても、残りの項目を確かめ直させる', () => {
      swapAndRename()
      select(steps.value[0]!.id)
      removeCell(0, 0)
      expect(saveProblem()).toContain('確かめると')
    })

    it('動かさずに項目を外すだけなら、確かめずに保存できる', () => {
      select('take')
      removeCell(0, 0)
      expect(saveProblem()).toBe('')
    })
  })

  it('値の取得どうしなら、確かめた写真と値を残す', async () => {
    const flow = savedFlow()
    flow.definition.actions.push({ kind: 'extract', fields: [{ name: '品名', css: 'h1' }] })
    openEditor(flow)
    await check()
    moveStep(2, 3)
    expect(editedFlow().actions.slice(2)).toMatchObject([
      { fields: [{ name: '価格' }] },
      { fields: [{ name: '品名' }] },
    ])
    expect([isConfirmed(), shots.value.length, saveProblem()]).toEqual([true, 5, ''])
    expect(steps.value[2]!.picks[0]!.text).toBe('1円')
  })

  it('確かめている間は動かさない', async () => {
    openEditor(savedFlow())
    const running = check()
    moveStep(0, 1)
    expect(kinds()).toEqual(['fill', 'click'])
    await running
  })
})

describe('保存したフローを編集する', () => {
  beforeEach(() => openEditor(savedFlow()))

  it('開いただけではページを操作せず、名前だけなら確かめずに保存できる', () => {
    flowName.value = '新しい名前'
    expect(requests).toEqual([])
    expect(saveProblem()).toBe('')
  })

  it('画面を残すかどうかだけなら、確かめずに保存でき、前回の結果も消えない', () => {
    openEditor({ ...savedFlow(), lastRun: {} as FlowSummary['lastRun'] })
    keepsShots.value = false
    expect([saveProblem(), losesResult()]).toEqual(['', false])
    rewriteStep(0, 'キャベツ')
    expect(losesResult()).toBe(true)
  })

  it.each<[string, () => void, string[]]>([
    ['文字を変える', () => rewriteStep(0, 'キャベツ'), ['0']],
    ['押すものを選び直す', () => chooseControl({ ...button, css: 'css:light=a' }), ['0', '1']],
    ['間に手順を足す', () => addStep(1, 'click'), ['0', '1']],
    ['手順を外す', () => removeStep(0), ['0']],
    ['最後の手順を外す', () => removeStep(1), ['0', '1']],
    ['URL を変える', () => changeAddress('https://example.com/b'), []],
  ])('%sと、その手順より前の写真だけが残り、確かめるまで保存できない', async (_, change, kept) => {
    await check()
    select(steps.value[1]!.id)
    change()
    expect(shots.value.map((item) => item?.image)).toEqual(kept)
    expect(saveProblem()).not.toBe('')
  })

  it.each<[string, () => Promise<void>]>([
    ['確かめたあとに、最後の手順を外した', async () => removeStep(1)],
    [
      '設定の終わっていない最後の手順の手前まで確かめて、その手順を外した',
      async () => {
        addStep(2, 'click')
        await check()
        removeStep(2)
      },
    ],
  ])('%sときは、前の値を確認済みとして扱わない', async (_, change) => {
    await check()
    await change()
    select('take')
    expect(isConfirmed()).toBe(false)
    expect(takeProgress().text).not.toBe('確認済み')
    expect(shownShot()).toBeUndefined()
  })

  it('途中で止まったら、その手順と直前の写真を出し、直すまで保存できない', async () => {
    rewriteStep(0, 'キャベツ')
    stopAt = 1
    await check()
    expect(selected.value).toBe(steps.value[1]!.id)
    expect(shownShot()?.image).toBe('1')
    expect(stopped.value).toBe('止まりました')
    expect([0, 1].map((index) => stepProgress(index).tone)).toEqual(['done', 'bad'])
    expect(saveProblem()).toBe('手順 3 で止まりました')
    stopAt = null
    await check()
    expect(saveProblem()).toBe('')
  })

  it('確かめている間は、押すものを選び直せない', async () => {
    await check()
    select(steps.value[1]!.id)
    const checking = check()
    chooseControl({ ...button, css: 'css:light=a' })
    await checking
    expect(steps.value[1]!.target).toEqual({ by: 'role', role: 'button', name: '絞り込む' })
  })

  it('取れなくなった値を知らせる', async () => {
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      const view = await readView(answer(JSON.parse(init.body as string)))
      return respondView({ ...view, saved: [{ css: 'p', text: null }] })
    }) as unknown as typeof fetch
    await check()
    expect(takeProgress()).toEqual({ text: '取れない値あり', tone: 'bad' })
  })
})

describe('途中の取得', () => {
  beforeEach(async () => {
    openEditor(savedFlow())
    await check()
  })

  it('足しても外しても確かめ直さずに、その場の写真から選んで保存できる', () => {
    addStep(1, 'extract')
    expect([isPickable(), isConfirmed()]).toEqual([true, true])
    expect(shownShot()?.image).toBe('1')
    expect(saveProblem()).toContain('取得する値')
    pickText({ ...price, css: 'b' })
    renamePick(0, '途中')
    expect(saveProblem()).toBe('')
    expect(editedFlow().actions[1]).toEqual({
      kind: 'extract',
      fields: [{ name: '途中', css: 'b' }],
    })
    expect(lastPicks.value.map(({ name }) => name)).toEqual(['価格'])
    removeStep(1)
    expect(saveProblem()).toBe('')
    expect(shots.value.map((item) => item?.image)).toEqual(['0', '1', '2'])
  })

  it('URL を開く手順の直後にコピーを挿入して選択し、最後の取得はそのまま残す', async () => {
    addStep(1, 'goto')
    rewriteStep(1, 'https://example.com/list')
    await check()
    const before = steps.value
    const source = before[1]!
    copyStep(source.id)
    const copy = steps.value[2]!
    expect(steps.value).toEqual(before.toSpliced(2, 0, copy))
    expect(copy.id).not.toBe(source.id)
    expect(copy).toEqual({ ...source, id: copy.id })
    expect(selected.value).toBe(copy.id)
    expect(editedFlow().fields).toEqual([{ name: '価格', css: 'p' }])
    expect([shownShot()?.image, isConfirmed()]).toEqual(['2', false])
  })

  it('途中の取得をコピーしても後続の写真と確認結果を保ち、名前を変えれば保存できる', () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '途中')
    copyStep(steps.value[1]!.id)
    expect(selected.value).toBe(steps.value[2]!.id)
    expect(picks.value[0]).toMatchObject({ name: '途中', css: 'b', text: '1円' })
    expect(shots.value.map((item) => item?.image)).toEqual(['0', '1', '1', '1', '2'])
    expect(stepProgress(3).tone).toBe('done')
    expect(isConfirmed()).toBe(true)
    expect(saveProblem()).toBe('値の名前が重なっています')
    renamePick(0, '途中 2')
    expect(steps.value[1]!.picks[0]!.name).toBe('途中')
    expect(saveProblem()).toBe('')
  })

  it('操作をコピーすると後続の取得は設定だけを残し、古い値を消す', () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '途中')
    copyStep(steps.value[0]!.id)
    expect(steps.value[2]!.picks).toEqual([{ name: '途中', css: 'b' }])
    expect(stepProgress(2).text).toBe('未確認')
    expect(isConfirmed()).toBe(false)
  })

  it('最後の取得をコピーでき、ログインの印は写さない', () => {
    const count = steps.value.length
    copyStep('take')
    expect(steps.value.slice(count).map(({ kind }) => kind)).toEqual(['extract', 'extract'])
    expect(selected.value).toBe(steps.value.at(-1)!.id)
    expect(showsLastTake()).toBe(false)
    const at = steps.value.findIndex(({ kind }) => kind === 'click')
    markLoginEnd(at, true)
    copyStep(steps.value[at]!.id)
    expect(steps.value[at + 1]).not.toHaveProperty('endsLogin')
  })

  it('ほかの取得と同じ名前は使えず、最後の取得は空でもよい', () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '価格')
    expect(saveProblem()).toBe('値の名前が重なっています')
    select('take')
    removePick(0)
    expect(saveProblem()).toBe('')
  })

  it('オブジェクトにすると、キーを付けるまで保存できず、同じキーの手順を知らせる', () => {
    group.value = ''
    expect(saveProblem()).toBe('オブジェクトにキーを付けてください')
    group.value = ' user '
    expect(saveProblem()).toBe('')
    expect(editedFlow()).toMatchObject({ fields: [{ name: '価格' }], group: 'user' })
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '価格')
    expect(saveProblem()).toBe('')
    group.value = 'user'
    expect(sameGroupSteps()).toEqual([5])
    expect(repeatedNames()).toEqual(['user.価格'])
    expect(saveProblem()).toBe('値の名前が重なっています')
    renamePick(0, '途中')
    expect([repeatedNames(), saveProblem()]).toEqual([[], ''])
    group.value = undefined
    renamePick(0, 'user')
    expect(repeatedNames()).toEqual(['user'])
  })

  it('キーだけを変えても、保存すると前回の結果が消えることを知らせる', () => {
    const lastRun = { flowId: 'saved', steps: [] } as unknown as Run
    openEditor({ ...savedFlow(), lastRun })
    expect(losesResult()).toBe(false)
    group.value = 'user'
    expect(losesResult()).toBe(true)
  })

  it('途中の取得があれば最後の取得を外せて、途中の取得もなくなると戻る', async () => {
    addStep(2, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '途中')
    expect(showsLastTake()).toBe(true)
    select('take')
    removing.value = 'take'
    confirmRemoval()
    expect([showsLastTake(), selected.value]).toEqual([false, steps.value[2]!.id])
    expect([editedFlow().fields, saveProblem()]).toEqual([[], ''])
    openEditor({ ...savedFlow(), definition: editedFlow() })
    expect(selected.value).toBe(steps.value[2]!.id)
    removeStep(2)
    expect([showsLastTake(), selected.value]).toEqual([true, 'take'])
  })

  it('外すと決めた手順だけを外す', () => {
    const [first, second] = steps.value
    removing.value = first!.id
    expect(steps.value).toHaveLength(2)
    confirmRemoval()
    expect(steps.value.map(({ id }) => id)).toEqual([second!.id])
    confirmRemoval()
    expect(steps.value).toHaveLength(1)
  })

  it('控えから戻しても、オブジェクトのキーが残る', () => {
    group.value = 'last'
    addStep(1, 'extract')
    group.value = 'midway'
    const kept = JSON.parse(JSON.stringify(currentEdit()))
    openEditor(savedFlow(), null, kept)
    expect(group.value).toBe('midway')
    select('take')
    expect(group.value).toBe('last')
  })

  it('確かめると、途中で取れた値をその手順に入れる', async () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    await check()
    expect(requests.at(-1)?.actions[1]).toEqual({
      kind: 'extract',
      fields: [{ name: '', css: 'b' }],
    })
    expect(picks.value[0]?.text).toBe('途中')
    expect(lastPicks.value[0]?.text).toBe('1円')
  })

  it('手前の操作を外したら、外す前の値を見せない', async () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    await check()
    removeStep(0)
    expect(picks.value).toEqual([{ name: '', css: 'b' }])
    expect(isConfirmed()).toBe(false)
  })

  it('URL を変えてプレビューしたら、前のページの値を見せない', async () => {
    addStep(0, 'extract')
    pickText({ ...price, css: 'b' })
    await check()
    expect(picks.value[0]?.text).toBe('途中')
    changeAddress('https://example.com/b')
    await preview()
    expect(isPickable()).toBe(true)
    expect(picks.value).toEqual([{ name: '', css: 'b' }])
  })

  it('控えから戻しても、途中の値が残る', () => {
    addStep(1, 'extract')
    pickText({ ...price, css: 'b' })
    renamePick(0, '途中')
    const kept = JSON.parse(JSON.stringify(currentEdit()))
    openEditor(savedFlow(), null, kept)
    expect(picks.value).toEqual([{ name: '途中', css: 'b' }])
  })
})

describe('古くなった写真', () => {
  const source = (name: string) => `data:image/jpeg;base64,${name}`

  it('手順を変えて写真がなくなったら、前の写真を背景用に返す', async () => {
    openEditor(savedFlow())
    await check()
    rewriteStep(0, 'キャベツ')
    select('take')
    expect(shownShot()).toBeUndefined()
    expect(oldPhoto()).toBe(source('2'))
    addStep(2, 'click')
    expect(oldPhoto()).toBe(source('1'))
  })

  it('URL を変えたら、別のページの写真は返さない', async () => {
    openEditor(savedFlow())
    await check()
    changeAddress('https://example.com/b')
    expect(oldPhoto()).toBeUndefined()
  })

  it('確かめる前は、前回の実行の画面を返す', () => {
    const flow = savedFlow()
    const shot = { width: 1, height: 1, marks: [] }
    const log = Array.from({ length: 4 }, () => ({ ms: 1, details: [], shot }))
    flow.lastRun = { flowId: 'saved', finishedAt: 'x', steps: ['', '', '', ''], log } as never
    openEditor(flow)
    expect(oldPhoto()).toBe('/api/flows/saved/shots/3?at=x')
  })
})

describe('確かめている途中の表示', () => {
  let push: (line: string) => Promise<void>
  let end: () => void
  let sent: { fresh?: boolean }

  beforeEach(() => {
    openEditor(savedFlow())
    globalThis.fetch = (async (_: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string)
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = async (line) => {
            controller.enqueue(new TextEncoder().encode(line))
            await Bun.sleep(5)
          }
          end = () => controller.close()
        },
      })
      return new Response(body)
    }) as unknown as typeof fetch
  })

  const tones = () => [openProgress(), stepProgress(0), stepProgress(1), takeProgress()]
  const texts = () => tones().map(({ text }) => text)

  it('届いた写真と、操作している手順を順に見せ、終わったら結果に切り替える', async () => {
    const done = check()
    await Bun.sleep(5)
    expect(liveShot()).toBeUndefined()
    expect(checkingText()).toBe('手順 1 / 4：ページを開いています')
    expect(texts()).toEqual(['実行中', '', '', ''])
    const first = eventLine({ shot: shot('0') })
    await push(first.slice(0, 20))
    await push(first.slice(20))
    expect(liveShot()?.image).toBe('0')
    expect(checkingText()).toBe('手順 2 / 4：「品名」に入力しています')
    await push(eventLine({ shot: shot('1') }))
    expect(liveShot()?.image).toBe('1')
    expect(checkingText()).toBe('手順 3 / 4：「絞り込む」を押しています')
    expect(texts()).toEqual(['確認済み', '確認済み', '実行中', ''])
    expect(shots.value).toEqual([])
    await push(eventLine({ shot: shot('2') }))
    expect(checkingText()).toBe('手順 4 / 4：値を取得しています')
    const { actions } = savedFlow().definition
    const saved = [{ css: 'p', text: '1円' }]
    await push(
      eventLine({ view: { title: '', actions, stopped: null, midway: [], saved, lists: [] } }),
    )
    await done
    expect(liveShot()).toBeUndefined()
    expect(shots.value.map((item) => item?.image)).toEqual(['0', '1', '2'])
    expect(isConfirmed()).toBe(true)
  })

  it('ログイン済みで始まったら、飛ばした手順には前の写真を残し、なければ空にする', async () => {
    for (const before of [undefined, 'old']) {
      if (before) shots.value = [shot(before), shot(before), shot(before)]
      const done = check()
      await Bun.sleep(5)
      await push(eventLine({ resumed: 2 }))
      expect(checkingText()).toBe('ログイン済みの状態から開始。手順 1 / 4：ページを開いています')
      await push(eventLine({ shot: shot('2') }))
      expect(checkingText()).toBe('ログイン済みの状態から開始。手順 4 / 4：値を取得しています')
      const { actions } = savedFlow().definition
      const saved = [{ css: 'p', text: '1円' }]
      await push(
        eventLine({ view: { title: '', actions, stopped: null, midway: [], saved, lists: [] } }),
      )
      await done
      expect(shots.value.map((item) => item?.image)).toEqual([before, before, '2'])
      expect(isConfirmed()).toBe(true)
      expect(texts()).toEqual(['確認済み', '確認済み', '確認済み', '確認済み'])
    }
  })

  const missed = { saved: [{ css: 'p', text: null }], lists: [] }
  const nothing = { saved: [], lists: [] }
  it.each([
    ['操作で止まった', { stopped: '止まりました', midway: [], ...nothing }],
    ['最後の値が見つからない', { stopped: null, midway: [], ...missed }],
    ['途中の値が見つからない', { stopped: null, midway: [missed], ...nothing }],
    ['一覧が見つからない', { stopped: null, midway: [], saved: [], lists: [null] }],
  ])('ログイン済みで始めて%sら、設定があるときだけ、1 回だけやり直す', async (_, result) => {
    const view = { title: '', actions: savedFlow().definition.actions, ...result }
    markLoginEnd(1, true)
    for (const retries of [false, true]) {
      setLoginRetry(1, retries)
      const done = check({ fresh: true })
      await Bun.sleep(5)
      expect(sent.fresh).toBe(true)
      await push(eventLine({ resumed: 1 }))
      await push(eventLine({ shot: shot('2') }))
      await push(eventLine({ view }))
      await Bun.sleep(5)
      expect(checking.value).toBe(retries)
      if (retries) {
        expect(sent.fresh).toBe(false)
        expect(checkingText()).toContain('ログインからやり直し')
        await push(eventLine({ shot: shot('0') }))
        await push(eventLine({ view }))
      }
      await done
      expect(checking.value).toBe(false)
    }
  })

  it.each<[string, () => void, string[], number]>([
    ['中止する', () => cancelCheck(), ['0', '1'], 2],
    ['手順を外す', () => removeStep(1), ['0', '1'], 1],
  ])('確かめている間に%sと、そこで止まり、届いた写真は残る', async (_, stop, kept, count) => {
    const done = check()
    await Bun.sleep(5)
    await push(eventLine({ shot: shot('0') }))
    await push(eventLine({ shot: shot('1') }))
    stop()
    expect(checking.value).toBe(false)
    await push(eventLine({ shot: shot('2') }))
    await done
    expect(shots.value.map((item) => item?.image)).toEqual(kept)
    expect(steps.value).toHaveLength(count)
    expect([isConfirmed(), editorError.value]).toEqual([false, ''])
  })

  it('途中で接続が切れたら知らせ、届いた写真で確認済みにしない', async () => {
    const done = check()
    await Bun.sleep(5)
    await push(eventLine({ shot: shot('0') }))
    end()
    await done
    expect(editorError.value).toContain('接続が切れました')
    expect(checking.value).toBe(false)
    expect(shots.value).toEqual([])
    expect(isConfirmed()).toBe(false)
  })

  it('閉じて開き直した画面には、前の写真を出さない', async () => {
    const done = check()
    await Bun.sleep(5)
    closeEditor()
    openEditor(savedFlow())
    await push(eventLine({ shot: shot('0') }))
    await done
    expect(liveShot()).toBeUndefined()
    expect(shots.value).toEqual([])
  })
})

describe('ログインの終わり', () => {
  it('1 つの手順だけに付き、付け外ししても確かめ直しや前回の結果の削除は要らない', () => {
    const flow = savedFlow()
    flow.lastRun = {} as FlowSummary['lastRun']
    openEditor(flow)
    markLoginEnd(1, true)
    expect(editedFlow().actions[1]).toMatchObject({ kind: 'click', endsLogin: true })
    expect(saveProblem()).toBe('')
    expect(losesResult()).toBe(false)
    expect(isDraftSaved()).toBe(false)
    markLoginEnd(1, false)
    expect(editedFlow().actions).toEqual(flow.definition.actions)
  })

  it('やり直す設定は印と一緒に保存し、印を外すと消える', () => {
    openEditor(savedFlow())
    markLoginEnd(1, true)
    setLoginRetry(1, true)
    expect(editedFlow().actions[1]).toMatchObject({ endsLogin: true, retriesLogin: true })
    markLoginEnd(1, false)
    markLoginEnd(1, true)
    expect(editedFlow().actions[1]).not.toHaveProperty('retriesLogin')
  })

  it('印を外すか、印の付いた手順を外すと、また付けられる', () => {
    openEditor(savedFlow())
    expect(hasLoginEnd()).toBe(false)
    markLoginEnd(1, true)
    expect(hasLoginEnd()).toBe(true)
    markLoginEnd(1, false)
    expect(hasLoginEnd()).toBe(false)
    markLoginEnd(1, true)
    removeStep(1)
    expect(hasLoginEnd()).toBe(false)
  })
})

describe('プレビュー', () => {
  it('手順がなければ、そのまま値を選んで保存できる', async () => {
    openEditor()
    changeAddress(url)
    await preview()
    expect(shownShot()?.image).toBe('0')
    select('take')
    pickText(price)
    renamePick(0, '価格')
    expect(saveProblem()).toBe('')
  })

  it('手順があっても操作せず、最初の画面だけを出し、確認済みにしない', async () => {
    openEditor(savedFlow())
    select('open')
    changeAddress('https://example.com/b')
    await preview()
    expect(requests).toEqual([
      {
        fresh: false,
        id: 'saved',
        url: 'https://example.com/b',
        actions: [],
        saved: [],
        lists: [],
      },
    ])
    expect(shownShot()?.image).toBe('0')
    expect(selected.value).toBe('open')
    expect(isConfirmed()).toBe(false)
    expect(stepProgress(0).text).toBe('未確認')
    expect(saveProblem()).toContain('確かめると')
  })

  it('画面が出ているときは、開き直さない', async () => {
    openEditor(savedFlow())
    await check()
    await preview()
    expect(requests).toHaveLength(1)
    expect(isConfirmed()).toBe(true)
  })
})

describe('一時保存', () => {
  let calls: [string, string][]
  let sent: { id: string | null; version: string | null; content: DraftContent }[]

  beforeEach(() => {
    calls = []
    sent = []
    const inspect = globalThis.fetch
    globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
      const { pathname: path, search } = new URL(input, 'http://localhost')
      if (path === '/api/pages') return inspect(input, init)
      calls.push([init.method ?? 'GET', path + search])
      if (path === '/api/drafts') {
        sent.push(JSON.parse(init.body as string))
        return Response.json({ id: sent.at(-1)!.id ?? 'draft', savedAt: `v${sent.length}` })
      }
      if (init.method === 'GET') return Response.json({ flows: [], drafts: [], problems: [] })
      return Response.json({ id: 'saved', ok: true })
    }) as unknown as typeof fetch
  })

  it('確かめていない書きかけを残し、続きから開ける', async () => {
    openEditor()
    changeAddress(url)
    addStep(0, 'click')
    chooseControl(button)
    addStep(1, 'fill')
    await saveDraft()
    expect(requests).toEqual([])
    expect(isDraftSaved()).toBe(true)
    const draft: Draft = { ...sent[0]!.content, id: 'draft', savedAt: 'v1', base: null }
    openEditor(null, draft)
    expect(steps.value).toMatchObject([
      { kind: 'click', label: '絞り込む', target: { css: button.css } },
      { kind: 'fill', target: null },
    ])
    expect(isDraftSaved()).toBe(true)
    flowName.value = '価格'
    expect(isDraftSaved()).toBe(false)
    await saveDraft()
    expect(sent.map(({ id, version }) => [id, version])).toEqual([
      [null, null],
      ['draft', 'v1'],
    ])
  })

  it('保存したフローの変更は、そのフローの下書きになり、フローを保存すると消える', async () => {
    openEditor(savedFlow())
    flowName.value = '新しい名前'
    await saveDraft()
    expect(sent[0]!.id).toBe('saved')
    await saveFlow()
    expect(calls).toContainEqual(['PUT', '/api/flows/saved'])
    expect(calls).toContainEqual(['DELETE', '/api/drafts/saved?version=v1'])
  })

  it('編集を始めたあとに元のフローが変わっていれば、下書きを開いたときに知らせる', async () => {
    const flow = savedFlow()
    openEditor(flow)
    rewriteStep(0, 'キャベツ')
    await saveDraft()
    const draft: Draft = {
      ...sent[0]!.content,
      id: 'saved',
      savedAt: 'v1',
      base: flow.definition,
    }
    openEditor(flow, draft)
    expect(draftWarning.value).toBe('')
    openEditor({ ...flow, definition: { ...flow.definition, name: '別の名前' } }, draft)
    expect(draftWarning.value).toContain('変更されました')
    openEditor(null, draft)
    expect(draftWarning.value).toContain('新しいフロー')
  })

  it('説明を下書きに残し、続きから開いて、再読み込みしても戻す', async () => {
    openEditor()
    changeAddress(url)
    flowDescription.value = '価格を取る'
    const kept = currentEdit()
    await saveDraft()
    openEditor(null, { ...sent[0]!.content, id: 'draft', savedAt: 'v1', base: null })
    expect(flowDescription.value).toBe('価格を取る')
    openEditor(null, null, kept)
    expect(flowDescription.value).toBe('価格を取る')
  })

  it('一時保存を断られても、元のフローが変わっている知らせを残す', async () => {
    const flow = savedFlow()
    const { url, name, fields } = flow.definition
    openEditor(flow, {
      url,
      name,
      description: '',
      fields,
      steps: [],
      screenshots: true,
      id: 'saved',
      savedAt: 'v1',
      base: null,
    })
    globalThis.fetch = (async () =>
      Response.json({ error: '更新されました' }, { status: 409 })) as unknown as typeof fetch
    flowName.value = '新しい名前'
    await saveDraft()
    expect(editorAlerts()).toEqual(['更新されました', draftWarning.value])
    expect(draftWarning.value).toContain('変更されました')
  })

  it('下書きの続きを一時保存すると、再読み込み用の控えも新しい版になる', async () => {
    const draft: Draft = {
      url,
      name: '価格',
      description: '',
      steps: [],
      fields: [],
      screenshots: true,
      id: 'draft',
      savedAt: 'v0',
      base: null,
    }
    openEditor(null, draft)
    let kept: ReturnType<typeof currentEdit> = null
    const stop = effect(() => {
      kept = currentEdit()
    })
    flowName.value = '新しい名前'
    await saveDraft()
    await Bun.sleep(0)
    stop()
    openEditor(null, { ...draft, ...sent[0]!.content, savedAt: 'v1' }, kept)
    expect(isDraftSaved()).toBe(true)
    flowName.value = '別の名前'
    await saveDraft()
    expect(sent.map(({ version }) => version)).toEqual(['v0', 'v1'])
  })

  it('一時保存していなければ、フローを保存しても下書きを消さない', async () => {
    openEditor(savedFlow())
    flowName.value = '新しい名前'
    await saveFlow()
    expect(calls.map(([method]) => method)).not.toContain('DELETE')
  })
})

describe('再読み込みしたときの復元', () => {
  const reopen = (flow: FlowSummary | null, draft: Draft | null = null) => {
    const kept = structuredClone(currentEdit())
    closeEditor()
    openEditor(flow, draft, kept)
  }

  it('保存していない変更と、選んでいた手順を戻し、写真は撮り直すまで出さない', async () => {
    openEditor()
    changeAddress(url)
    await check()
    addStep(0, 'click')
    chooseControl(button)
    addStep(1, 'fill')
    reopen(null)
    expect(flowName.value).toBe(`${url} の題名`)
    expect(steps.value).toMatchObject([
      { kind: 'click', label: '絞り込む', target: { css: button.css } },
      { kind: 'fill', target: null },
    ])
    expect(selected.value).toBe(steps.value[1]!.id)
    expect([shots.value.length, isConfirmed(), requests.length]).toEqual([0, false, 1])
  })

  it('変えていなければ、ほかで保存された新しい内容を出す', () => {
    const flow = savedFlow()
    openEditor(flow)
    select('open')
    reopen({ ...flow, definition: { ...flow.definition, name: '新しい名前' } })
    expect(flowName.value).toBe('新しい名前')
    expect(selected.value).toBe('open')
    expect(draftWarning.value).toBe('')
  })

  it('変えたあとに元のフローが変わっていれば、変更を残して知らせる', () => {
    const flow = savedFlow()
    openEditor(flow)
    rewriteStep(0, 'キャベツ')
    reopen({ ...flow, definition: { ...flow.definition, name: '別の名前' } })
    expect(steps.value[0]!.text).toBe('キャベツ')
    expect(draftWarning.value).toContain('変更されました')
  })

  it('説明の欄がない版で控えた変更も戻し、元のフローが変わったとは知らせない', () => {
    const flow = savedFlow()
    openEditor(flow)
    rewriteStep(0, 'キャベツ')
    const kept = JSON.parse(
      JSON.stringify(currentEdit(), (key, value) => (key === 'description' ? undefined : value)),
    )
    closeEditor()
    openEditor(flow, null, kept)
    expect([steps.value[0]!.text, flowDescription.value]).toEqual(['キャベツ', ''])
    expect(saveProblem()).toBe('最初から確かめると、保存できます')
    expect(draftWarning.value).toBe('')
  })

  it('下書きを変えていれば、同じ版の下書きだけを一時保存済みと比べる', () => {
    const draft: Draft = {
      url,
      name: '価格',
      description: '',
      steps: [],
      fields: [],
      screenshots: true,
      id: 'd',
      savedAt: 'v1',
      base: null,
    }
    openEditor(null, draft)
    flowName.value = '新しい名前'
    reopen(null, draft)
    expect([flowName.value, isDraftSaved()]).toEqual(['新しい名前', false])
    flowName.value = '価格'
    expect(isDraftSaved()).toBe(true)
    flowName.value = '新しい名前'
    reopen(null, { ...draft, savedAt: 'v2' })
    flowName.value = '価格'
    expect(isDraftSaved()).toBe(false)
  })
})

describe('シークレットの入力', () => {
  const password = { ...input, name: 'パスワード', password: true }
  const registered = (origin: string) => {
    flowList.value = {
      flows: [],
      drafts: [],
      problems: [],
      credentials: [{ owner: 'saved', origin, name: 'パスワード' }],
      secretKeyProblem: null,
      mcpTokenIssuedAt: null,
    }
  }

  beforeEach(async () => {
    registered('https://example.com')
    openEditor(savedFlow())
    await check()
    addStep(2, 'fill')
  })

  afterEach(() => {
    flowList.value = null
  })

  it('パスワード欄を選ぶと、入力した文字を捨てて、シークレットを選ばせる', () => {
    rewriteStep(2, 'typed')
    chooseControl(password)
    expect(steps.value[2]).toMatchObject({ text: '', credential: '' })
    expect(stepProgress(2).text).toBe('シークレットを選ぶ')
  })

  it('選んだシークレットの Key だけを送る', async () => {
    chooseControl(password)
    changeInput(2, 'パスワード')
    await check()
    expect(requests.at(-1)?.actions[2]).toEqual({
      kind: 'fill',
      target: { by: 'css', css: password.css },
      credential: 'パスワード',
    })
  })

  it('URL を別のサイトに変えると、登録し直すまで保存できない', () => {
    chooseControl(password)
    changeInput(2, 'パスワード')
    changeAddress('https://other.example/a')
    expect(stepProgress(2).text).toBe('シークレットを登録')
    expect(saveProblem()).toContain('手順 4')
  })
})

describe('一覧', () => {
  const cellText = (index: number, cell: string, text = `${cell}${index}`): PageText => ({
    ...price,
    css: `${text}-${index}`,
    text,
    rows: [
      ...(cell.startsWith('t') ? [{ css: `tags${index}`, index: Number(cell[1]), cell: 'b' }] : []),
      { css: 'li', index, cell, ...(cell.startsWith('t') && { many: 't' }) },
    ],
  })
  const texts = [
    cellText(0, 'a'),
    cellText(0, 't1'),
    cellText(0, 't2'),
    cellText(1, 'a'),
    cellText(2, 'a'),
    cellText(2, 't1'),
    cellText(3, 'a'),
  ]
  const row = (index: number, y: number, size: number) => ({
    index,
    x: 0,
    y,
    width: size,
    height: size,
  })
  const groups = [
    { css: 'tags0', rows: [row(1, 0, 10), row(2, 10, 10)] },
    { css: 'li', rows: [row(0, 0, 50), row(1, 50, 50), row(2, 100, 50), row(3, 150, 50)] },
  ]
  const inTag = { x: 5, y: 5 }

  async function openTexts() {
    openEditor()
    changeAddress(url)
    select('take')
    await check()
    shots.value = [{ ...shot('list'), texts, groups }]
  }

  async function openList() {
    await openTexts()
    take({ kind: 'range', pick: null })
    chooseRange('li', inTag)
  }

  const rowsOf = (index: number) => {
    const pick = picks.value[index]!
    return isListPick(pick) ? listRows(pick, texts) : undefined
  }

  it('1 件の中のタグではなく、まとまりの大きい並びを 1 件分の候補にする', () => {
    const spots = suggestedSpots(groups, texts)
    expect(new Set(spots.map(({ group }) => group.css))).toEqual(new Set(['li']))
  })

  it('大きな枠の上に小さな枠を重ね、どちらも選べるようにする', () => {
    const wide = { css: 'main', rows: [row(0, 0, 5), row(1, 0, 500)] }
    const outer = [0, 1].map((index) => ({
      ...cellText(0, 'x'),
      rows: [{ css: 'main', index, cell: 'x' }],
    }))
    const spots = suggestedSpots([wide, ...groups], [...texts, ...outer])
    expect(spots.map((spot) => spot.row.width)).toEqual([500, 50, 50, 50, 50, 5])
  })

  it('範囲を選ぶと、どの件にもある唯一の文字を取得し、確かめるときに送る', async () => {
    await openList()
    expect(taking.value).toEqual({ kind: 'cells', pick: 0 })
    expect(rowsOf(0)).toEqual([['a0'], ['a1'], ['a2'], ['a3']])
    limitList(0, '2')
    await check()
    expect(requests.at(-1)?.lists).toEqual([
      { css: 'li', limit: 2, cells: [{ css: 'a', many: false }] },
    ])
    expect(picks.value[0]!.rows).toEqual([['1円'], ['2円']])
  })

  it('先頭の件を飛ばしてから、件数を数える', async () => {
    await openList()
    skipRows(0, '1')
    limitList(0, '2')
    expect(rowsOf(0)).toEqual([['a1'], ['a2']])
    expect(framedRows()).toHaveLength(2)
    await check()
    expect(requests.at(-1)?.lists).toMatchObject([{ skip: 1, limit: 2 }])
    skipRows(0, '0')
    expect(picks.value[0]!.list).not.toHaveProperty('skip')
  })

  it('選んだ項目がない件を飛ばし、項目を並び替えても条件が残る', async () => {
    await openList()
    pickText(texts[5]!)
    renameCell(0, 1, 'tag')
    requireCell(0, 1)
    limitList(0, '2')
    expect(rowsOf(0)).toEqual([
      ['a0', 't10'],
      ['a2', 't12'],
    ])
    expect(framedRows()).toHaveLength(2)
    moveCell(0, 1, 0)
    expect(rowsOf(0)).toEqual([
      ['t10', 'a0'],
      ['t12', 'a2'],
    ])
    await check()
    expect(requests.at(-1)?.lists[0]!.cells).toEqual([
      { css: expect.any(String), many: false, required: true },
      { css: 'a', many: false },
    ])
    requireCell(0, null)
    expect(rowsOf(0)).toHaveLength(2)
    expect(rowsOf(0)?.[1]).toEqual([null, 'a1'])
  })

  it('条件で選ばれなかった行の文字を押しても、項目は外れない', async () => {
    await openList()
    pickText(texts[5]!)
    requireCell(0, 1)
    limitList(0, '1')
    const others = texts.filter(({ rows }) => rows.some(({ css, index }) => css === 'li' && index))
    expect(framedRows().map((row) => 'index' in row && row.index)).toEqual([0])
    for (const source of others) pickText(source)
    expect(picks.value[0]!.list!.cells).toHaveLength(2)
  })

  it('確かめた値も、項目と一緒に並び替える', async () => {
    await openList()
    pickText(texts[5]!)
    picks.value = picks.value.map((pick) => ({ ...pick, rows: [['a', 'b']] }))
    moveCell(0, 0, 1)
    expect(rowsOf(0)).toEqual([['b', 'a']])
    expect(picks.value[0]!.list!.cells[1]!.css).toBe('a')
  })

  it('値を並び替えると、返す順番が変わり、選んでいる一覧も付いていく', async () => {
    await openList()
    picks.value = [...picks.value, { name: 'x', css: 'x' }, { name: 'y', css: 'y' }]
    movePick(0, 2)
    expect(editedFlow().fields.map(({ css }) => css)).toEqual(['x', 'y', 'li'])
    expect(taking.value).toEqual({ kind: 'cells', pick: 2 })
    movePick(0, 1)
    expect(taking.value).toEqual({ kind: 'cells', pick: 2 })
  })

  it('折りたたんだ状態は、並び替えても付いていき、フローには残さない', async () => {
    await openList()
    picks.value = [...picks.value, { name: 'x', css: 'x' }]
    const saved = JSON.stringify([editedFlow(), currentEdit()])
    toggleFolded(0)
    expect(JSON.stringify([editedFlow(), currentEdit()])).toBe(saved)
    movePick(0, 1)
    expect(picks.value.map(({ folded }) => !!folded)).toEqual([false, true])
    toggleFolded(1)
    expect(picks.value[1]!.folded).toBe(false)
  })

  it('折りたたんだ一覧は、項目を足すと開き、外しても開かない', async () => {
    await openList()
    pickText(texts[5]!)
    toggleFolded(0)
    pickText(texts[5]!)
    expect(picks.value[0]).toMatchObject({ folded: true, list: { cells: [{ css: 'a' }] } })
    pickText(texts[5]!)
    expect(picks.value[0]).toMatchObject({ folded: false, list: { cells: [{}, {}] } })
  })

  it('範囲を狭めても広げても、残せる項目は引き継ぐ', async () => {
    await openTexts()
    pickText(texts[1]!)
    renamePick(0, 'tag')
    take({ kind: 'range', pick: null })
    chooseRange('li', inTag)
    expect(picks.value).toMatchObject([
      { name: '', css: 'li', list: { cells: [{ name: 'tag', css: 't1' }] } },
    ])
    expect(nextRange(0, 1)).toBeUndefined()
    resizeRange(0, -1)
    expect(picks.value).toMatchObject([
      { css: 'tags0', list: { cells: [{ name: 'tag', css: 'b' }] } },
    ])
    expect(nextRange(0, -1)).toBeUndefined()
    resizeRange(0, 1)
    expect(picks.value[0]).toMatchObject({ css: 'li', list: { cells: [{ name: 'tag' }] } })
  })

  it('枠の中の文字を選ぶたびに、名前の要る項目が増え、もう一度選ぶと外れる', async () => {
    await openList()
    renamePick(0, 'news')
    expect(saveProblem()).toBe('一覧の項目に名前を付けてください')
    renameCell(0, 0, 'x')
    expect(saveProblem()).toBe('')
    pickText(texts[5]!)
    expect(rowsOf(0)).toEqual([
      ['a0', 't10'],
      ['a1', null],
      ['a2', 't12'],
      ['a3', null],
    ])
    expect(saveProblem()).toBe('一覧の項目に名前を付けてください')
    renameCell(0, 1, 'x')
    expect(saveProblem()).toBe('項目の名前が重なっています')
    pickText(texts[1]!)
    expect(saveProblem()).toBe('')
    pickText(texts[0]!)
    expect(saveProblem()).toBe('一覧の中で取得する項目を選んでください')
  })

  it('文字だけにすると名前が要らず、項目を足すとオブジェクトに戻る', async () => {
    await openList()
    renamePick(0, 'news')
    setPlain(0, true)
    expect(saveProblem()).toBe('')
    pickText(texts[1]!)
    expect(picks.value[0]!.list!.plain).toBeUndefined()
    setPlain(0, true)
    expect(picks.value[0]!.list!.plain).toBeUndefined()
  })

  it('同じ枠をもう一度選ぶと、一覧を増やさず続きから選べる', async () => {
    await openList()
    renamePick(0, 'news')
    renameCell(0, 0, 'title')
    take({ kind: 'value' })
    take({ kind: 'range', pick: null })
    chooseRange('li', inTag)
    expect(picks.value).toMatchObject([
      { name: 'news', list: { cells: [{ name: 'title', css: 'a' }] } },
    ])
    expect(taking.value).toEqual({ kind: 'cells', pick: 0 })
  })

  it('項目を全部に切り替えると配列になり、ない件は空になる', async () => {
    await openList()
    pickText(texts[1]!)
    toggleMany(0, 1)
    expect(picks.value[0]!.list!.cells[1]).toEqual({ name: '', css: 't', many: true, single: 't1' })
    expect(rowsOf(0)).toEqual([
      ['a0', ['t10', 't20']],
      ['a1', []],
      ['a2', ['t12']],
      ['a3', []],
    ])
    toggleMany(0, 1)
    expect(picks.value[0]!.list!.cells[1]).toEqual({ name: '', css: 't1' })
  })

  it('全部から 1 つに戻すと、もとに選んでいた場所に戻る', async () => {
    await openList()
    pickText(texts[2]!)
    toggleMany(0, 1)
    toggleMany(0, 1)
    expect(picks.value[0]!.list!.cells[1]).toEqual({ name: '', css: 't2' })
  })

  describe('同じ並びの 2 つを、どちらも全部にしたとき', () => {
    const cells = () => picks.value[0]!.list!.cells.map(({ name, css }) => [name, css])

    async function openTags() {
      await openList()
      renamePick(0, 'news')
      renameCell(0, 0, 'title')
      pickText(texts[1]!)
      renameCell(0, 1, 'first')
      pickText(texts[2]!)
      renameCell(0, 2, 'second')
      toggleMany(0, 1)
      toggleMany(0, 2)
    }

    it('それぞれが、もとに選んでいた場所に戻る', async () => {
      await openTags()
      toggleMany(0, 1)
      toggleMany(0, 2)
      expect(cells()).toEqual([
        ['title', 'a'],
        ['first', 't1'],
        ['second', 't2'],
      ])
    })

    it('片方を外しても、残りはもとの場所に戻る', async () => {
      await openTags()
      removeCell(0, 1)
      toggleMany(0, 1)
      expect(cells()).toEqual([
        ['title', 'a'],
        ['second', 't2'],
      ])
    })

    it('同じ枠を選び直しても、項目ともとの場所が残る', async () => {
      await openTags()
      take({ kind: 'range', pick: 0 })
      chooseRange('li', inTag)
      toggleMany(0, 1)
      toggleMany(0, 2)
      expect(cells()).toEqual([
        ['title', 'a'],
        ['first', 't1'],
        ['second', 't2'],
      ])
    })

    it('もとの場所は、保存する内容に含めない', async () => {
      await openTags()
      const [field] = editedFlow().fields
      expect(field!.list!.cells[2]).toEqual({ name: 'second', css: 't', many: true })
    })
  })

  describe('全部を取得する項目を確かめ直したあと', () => {
    const savedTag = (text: PageText, others = text.rows): PageText => ({
      ...text,
      rows: [{ css: 'li', index: 0, cell: 't', many: 't' }, ...others],
    })

    it('外して選び直すと、選んだ 1 つを取得し、全部にも切り替えられる', async () => {
      await openList()
      const tags = [savedTag(texts[1]!), savedTag(texts[2]!)]
      shots.value = [{ ...shot('list'), texts: [texts[0]!, ...tags], groups }]
      pickText(tags[1]!)
      expect(picks.value[0]!.list!.cells[1]).toEqual({ name: '', css: 't2' })
      toggleMany(0, 1)
      expect(picks.value[0]!.list!.cells[1]).toEqual({
        name: '',
        css: 't',
        many: true,
        single: 't2',
      })
      pickText(tags[0]!)
      expect(picks.value[0]!.list!.cells).toHaveLength(1)
    })

    it('1 つだけの場所がなければ、全部を取得する', async () => {
      await openList()
      const tag = savedTag(texts[1]!, [])
      shots.value = [{ ...shot('list'), texts: [texts[0]!, tag], groups }]
      pickText(tag)
      expect(picks.value[0]!.list!.cells[1]).toEqual({ name: '', css: 't', many: true })
    })

    it('先に選んだ 1 つの値を取り込むときも、1 つだけの場所を使う', async () => {
      await openTexts()
      const tag = savedTag(texts[2]!)
      shots.value = [{ ...shot('list'), texts: [texts[0]!, tag], groups }]
      pickText(tag)
      take({ kind: 'range', pick: null })
      chooseRange('li', inTag)
      expect(picks.value[0]!.list!.cells).toEqual([{ name: '', css: 't2' }])
    })
  })

  it('一覧を外すと、選んでいる一覧の位置もずらす', async () => {
    await openList()
    take({ kind: 'range', pick: null })
    chooseRange('tags0', inTag)
    expect(taking.value).toEqual({ kind: 'cells', pick: 1 })
    removePick(0)
    expect(taking.value).toEqual({ kind: 'cells', pick: 0 })
    removePick(0)
    expect(taking.value).toEqual({ kind: 'range', pick: null })
  })

  it('件数を絞ると、その外の行は取得しないものとして見せる', () => {
    const place = { css: 'li', list: { limit: 1, cells: [{ name: '', css: 'a' }] } }
    expect([texts[0]!, texts[3]!].map((text) => cellAt(text, place, texts))).toEqual([0, -1])
  })
})
