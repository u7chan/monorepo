import { beforeEach, describe, expect, it } from 'bun:test'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadFlows } from '../../src/server/flows/load'
import { migrateYamlFlows } from '../../src/server/flows/migrate-yaml'
import { temporaryDir } from '../helpers'

const source = `id: prices
name: 店頭価格
description: 朝に見る
baseUrl: https://example.com
screenshots: false
steps:
  - goto: /prices?day=1
  - fill:
      role: textbox
      name: 品名
      value: トマト
  - fill:
      css: css:light=#key
      credential: 会員 ID
  - click:
      text: 絞り込む
  - extract:
      トマト:
        css: css:light=html > body > table > tbody > tr:nth-of-type(1) >
          td:nth-of-type(2)
      名前:
        list:
          css: tbody > tr
        limit: 2
        value:
          css: td
      価格表:
        list:
          css: tbody > tr
        fields:
          価格:
            css: td.price
          全部:
            css: td
            many: true
`

let dir: string

const write = (file: string, text: string) => writeFile(join(dir, file), text)

beforeEach(async () => {
  dir = await temporaryDir()
})

describe('migrateYamlFlows', () => {
  it('画面で作った YAML を、同じ ID と内容の JSON に変え、元のファイルを控えに残す', async () => {
    await write('any-name.yaml', source)
    await migrateYamlFlows(dir)
    expect(await loadFlows(dir)).toEqual({
      problems: [],
      flows: [
        {
          id: 'prices',
          definition: {
            url: 'https://example.com/prices?day=1',
            name: '店頭価格',
            description: '朝に見る',
            actions: [
              {
                kind: 'fill',
                target: { by: 'role', role: 'textbox', name: '品名' },
                text: 'トマト',
              },
              {
                kind: 'fill',
                target: { by: 'css', css: 'css:light=#key' },
                credential: '会員 ID',
              },
              { kind: 'click', target: { by: 'text', text: '絞り込む' } },
            ],
            fields: [
              {
                name: 'トマト',
                css: 'css:light=html > body > table > tbody > tr:nth-of-type(1) > td:nth-of-type(2)',
              },
              {
                name: '名前',
                css: 'tbody > tr',
                list: { limit: 2, cells: [{ name: '', css: 'td' }], plain: true },
              },
              {
                name: '価格表',
                css: 'tbody > tr',
                list: {
                  limit: null,
                  cells: [
                    { name: '価格', css: 'td.price' },
                    { name: '全部', css: 'td', many: true },
                  ],
                },
              },
            ],
            screenshots: false,
          },
        },
      ],
    })
    expect(await readFile(join(dir, 'any-name.yaml.bak'), 'utf8')).toBe(source)
    expect((await readdir(dir)).toSorted()).toEqual(['any-name.yaml.bak', 'prices.json'])
  })

  it.each([
    ['環境変数の入力', source.replace('value: トマト', 'secret: WORD')],
    ['ページを待つ手順', source.replace('- extract:', '- waitForUrl: /a\n  - extract:')],
    ['数値の指定', `${source.trimEnd()}\n            type: number\n`],
    ['取得のあとの手順', `${source}  - click:\n      text: 戻る\n`],
    ['壊れた書き方', 'id: ['],
  ])('%sがある YAML は変えずに残し、一覧で知らせる', async (_, handwritten) => {
    await write('prices.yaml', handwritten)
    await migrateYamlFlows(dir)
    expect(await readdir(dir)).toEqual(['prices.yaml'])
    expect(await loadFlows(dir)).toEqual({
      flows: [],
      problems: [
        { file: 'prices.yaml', message: 'YAML のフローは使えません。画面で作り直してください' },
      ],
    })
  })

  it('同じ ID のフローがあれば、上書きせずに残りを変換する', async () => {
    await write('prices.json', 'broken')
    await write('a.yaml', source)
    await write('b.yaml', source.replace('id: prices', 'id: other'))
    await migrateYamlFlows(dir)
    expect(await readFile(join(dir, 'prices.json'), 'utf8')).toBe('broken')
    expect((await readdir(dir)).toSorted()).toEqual([
      'a.yaml',
      'b.yaml.bak',
      'other.json',
      'prices.json',
    ])
  })

  it('フォルダーがなくても失敗しない', async () => {
    await migrateYamlFlows(join(dir, 'missing'))
  })
})
