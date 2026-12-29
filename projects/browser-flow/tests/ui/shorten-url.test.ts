import { describe, expect, it } from 'bun:test'
import { shortenUrl } from '../../src/client/ui/shorten-url'

describe('shortenUrl', () => {
  it.each([
    ['https://example.com/', 'example.com'],
    ['https://example.com/news/today', 'example.com/news/today'],
    ['https://example.com/mobile/record/level/search/?level=18', 'example.com/…/search/?level=18'],
    ['https://example.com/mobile/record/level/list/search', 'example.com/…/search'],
    [
      'https://example.com/a/b?q=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&page=12',
      'example.com/…aaaaaaaaaaaaaa&page=12',
    ],
    ['https://example.com/%E6%A2%A8', 'example.com/梨'],
    ['https://exam', 'exam'],
    ['入力の途中', '入力の途中'],
  ])('%s を、末尾を残して短くする', (url, text) => {
    const { host, tail } = shortenUrl(url)
    expect(host + tail).toBe(text)
  })

  it('長いホストでも、末尾の違いを残す', () => {
    const url = (page: number) => `https://${'sub.'.repeat(12)}example.com/a/b/list?page=${page}`
    expect(shortenUrl(url(1)).tail).toEndWith('/list?page=1')
    expect(shortenUrl(url(2)).tail).toEndWith('/list?page=2')
  })
})
