/** JSON source decoders keep attribution truthful and leave unconfirmed posts out of the library. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { expect, it, vi } from 'vitest'
import { parseSource, sourceRequestUrl, xtrackerHandle, type AuthorChecks } from '../src/sources.ts'
import type { NewsSource, NewsSourceId, NewsSourceKind } from '../src/types.ts'

const now = '2026-11-04T00:00:00.000Z'
const limits = { maxItemsPerFeed: 10, maxContentChars: 200, postLookbackDays: 3, maxAuthorChecks: 10 }
const addresses: Record<NewsSourceKind, string> = {
  feed: 'https://example.com/feed', factbase: 'https://rollcall.com/wp-json/factbase/v1/twitter',
  xtracker: 'https://xtracker.polymarket.com/api/users/elonmusk/posts', wallstreetcn: 'https://api.example.com/search',
}
const source = (kind: NewsSourceKind, speaker?: string): NewsSource => ({ id: brandString<NewsSourceId>(kind), kind, name: 'Source', url: addresses[kind],
  category: '人物发言', enabled: true, ...(speaker ? { speaker } : {}) })
const reply = (body: unknown, statusCode = 200): WebFetchResult => ({ statusCode, url: 'https://publish.x.com/oembed',
  body: { kind: 'text', content: typeof body === 'string' ? body : JSON.stringify(body) }, truncated: false })
const attribution = (handle: string) => reply({ html: `<blockquote><p>text</p>&mdash; Name (with parens) (@${handle}) <a href="https://x.com">date</a></blockquote>` })
const checks = (fetch: AuthorChecks['fetch'], overrides: Partial<AuthorChecks> = {}): AuthorChecks => ({
  retained: () => false, rejected: new Set(), fetch, signal: new AbortController().signal, ...overrides })
const unused = () => checks(() => Promise.reject(new Error('No request expected')))
const post = (id: string, content: string, createdAt = `2026-11-03T0${id.slice(-1)}:00:00.000Z`) => ({ platformId: id, content, createdAt })
const idOf = (url: string) => /status%2F(\d+)/u.exec(url)?.[1]

it('decodes Factba.se posts with screenshots and leaves out text-free posts and reposts', async () => {
  const long = '第一行'.repeat(40)
  const parsed = await parseSource(JSON.stringify({ data: [
    { date: '2026-11-03T19:00:40-05:00', text: `${long}\n第二行`, image_url: 'https://media-cdn.rollcall.com/1.jpg', post_url: 'https://truthsocial.com/@realDonaldTrump/posts/1?utm_source=a' },
    { date: '2026-11-03', text: 'No zone', image_url: null, post_url: 'https://truthsocial.com/@realDonaldTrump/posts/2' },
    { date: '2026-11-03T19:00:40-05:00', text: '[Video]', post_url: 'https://truthsocial.com/@realDonaldTrump/posts/3' },
    { date: '2026-11-03T19:00:40-05:00', text: 'RT @realDonaldTrump', post_url: 'https://truthsocial.com/@realDonaldTrump/posts/4' },
    { date: '2026-11-03T19:00:40-05:00', text: null, post_url: 'https://truthsocial.com/@realDonaldTrump/posts/5' },
    { date: '2026-11-03T19:00:40-05:00', text: 'Plain link', post_url: 'http://truthsocial.com/@realDonaldTrump/posts/6' },
    { date: '2026-11-03T19:00:40-05:00', text: 7, post_url: 'https://truthsocial.com/@realDonaldTrump/posts/7' },
  ] }), source('factbase', '特朗普'), now, limits, unused())
  expect(parsed.skipped).toBe(5)
  expect(parsed.articles[0]).toMatchObject({ speaker: '特朗普', imageUrl: 'https://media-cdn.rollcall.com/1.jpg',
    url: 'https://truthsocial.com/@realDonaldTrump/posts/1', publishedAt: '2026-11-04T00:00:40.000Z', title: `${long.slice(0, 80)}…`, contentTruncated: false })
  expect(parsed.articles[1]).toMatchObject({ title: 'No zone', publishedAt: null })
  expect(parsed.articles[1]).not.toHaveProperty('imageUrl')
})

it('decodes Wallstreetcn results, joins highlighted words and leaves out paid articles', async () => {
  const parsed = await parseSource(JSON.stringify({ data: { items: [
    { title: '<em>特朗</em><em>普</em>称“取胜”', content: '<p><em>特朗</em><em>普</em>表示</p>', display_time: 1793750400, uri: 'https://wallstreetcn.com/articles/1?keyword=x', image: { uri: 'https://img.example.com/1.jpg' } },
    { title: '无图', content: null, display_time: 1793750400, uri: 'https://wallstreetcn.com/articles/2', image: null },
    { title: '付费', display_time: 1793750400, uri: 'https://wallstreetcn.com/premium/articles/3', is_paid: true },
    { title: '   ', display_time: 1793750400, uri: 'https://wallstreetcn.com/articles/4' },
    { title: 7, display_time: 1793750400, uri: 'https://wallstreetcn.com/articles/5' },
  ] } }), source('wallstreetcn'), now, limits, unused())
  expect(parsed.skipped).toBe(3)
  expect(parsed.articles[0]).toMatchObject({ title: '特朗普称“取胜”', content: '特朗普表示', url: 'https://wallstreetcn.com/articles/1',
    imageUrl: 'https://img.example.com/1.jpg', publishedAt: '2026-11-04T00:00:00.000Z' })
  expect(parsed.articles[0]).not.toHaveProperty('speaker')
  expect(parsed.articles[1]).toMatchObject({ title: '无图', content: '' })
})

it.each(['factbase', 'wallstreetcn', 'xtracker'] as const)('reports an unreadable %s response', async (kind) => {
  const wrap = (rows: unknown[]) => JSON.stringify(kind === 'wallstreetcn' ? { data: { items: rows } } : { data: rows })
  const parse = (body: string) => parseSource(body, source(kind), now, limits, unused())
  await expect(parse('<html>blocked</html>')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  await expect(parse('{"other":[]}')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  await expect(parse(wrap([{ unexpected: true }]))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  await expect(parse(wrap([]))).resolves.toEqual({ articles: [], skipped: 0 })
})

it('keeps only posts whose author X confirms and does not look up rejected or retained posts again', async () => {
  const body = JSON.stringify({ data: [post('11', 'older own post\nhttps://pbs.twimg.com/media/a.jpg'), post('12', 'repost'), post('13', 'deleted'),
    post('14', 'https://pbs.twimg.com/media/only.jpg'), { platformId: 'bad', content: 'x', createdAt: now }] })
  const fetch = vi.fn<AuthorChecks['fetch']>(async (url) => {
    expect(url).toContain('https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Fi%2Fstatus%2F')
    const id = idOf(url)
    return id === '11' ? attribution('ElonMusk') : id === '12' ? attribution('someone') : reply('Not found', 404)
  })
  const state = checks(fetch)
  const first = await parseSource(body, source('xtracker', '马斯克'), now, limits, state)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(first.articles.map(item => item.url)).toEqual(['https://x.com/elonmusk/status/11'])
  expect(first.articles[0]).toMatchObject({ speaker: '马斯克', imageUrl: 'https://pbs.twimg.com/media/a.jpg', content: 'older own post', publishedAt: '2026-11-03T01:00:00.000Z' })
  expect(first.skipped).toBe(4)
  expect([...state.rejected].sort()).toEqual(['12', '13'])
  fetch.mockClear()
  const retainedId = first.articles[0]!.id
  const second = await parseSource(body, source('xtracker', '马斯克'), now, limits, { ...state, retained: id => id === retainedId })
  expect(fetch).not.toHaveBeenCalled()
  expect(second.articles.map(item => item.id)).toEqual([retainedId])
  await parseSource(JSON.stringify({ data: [] }), source('xtracker'), now, limits, state)
  expect(state.rejected.size).toBe(0)
})

it('leaves posts beyond the lookup budget or source deadline for the next collection', async () => {
  const body = JSON.stringify({ data: [post('1', 'one'), post('2', 'two'), post('3', 'three')] })
  const fetch = vi.fn<AuthorChecks['fetch']>(async () => attribution('elonmusk'))
  const budgeted = await parseSource(body, source('xtracker'), now, { ...limits, maxAuthorChecks: 1 }, checks(fetch))
  expect(fetch).toHaveBeenCalledOnce()
  expect(budgeted).toMatchObject({ skipped: 0, articles: [{ url: 'https://x.com/elonmusk/status/3' }] })
  const limited = await parseSource(body, source('xtracker'), now, { ...limits, maxItemsPerFeed: 2 }, checks(fetch))
  expect(limited.articles).toHaveLength(2)
  fetch.mockClear()
  const expired = new AbortController(); expired.abort()
  const late = await parseSource(body, source('xtracker'), now, limits, checks(fetch, { signal: expired.signal }))
  expect(fetch).not.toHaveBeenCalled()
  expect(late).toEqual({ articles: [], skipped: 0 })
})

it('fails loudly when no author can be confirmed and retries unconfirmed posts later', async () => {
  const body = JSON.stringify({ data: [post('1', 'one'), post('2', 'two')] })
  const answers: [string, (() => Promise<WebFetchResult>)][] = [
    ['transport', () => Promise.reject(new Error('reset'))], ['status', async () => reply('busy', 503)],
    ['missing author', async () => reply({ html: '<blockquote>no attribution</blockquote>' })],
  ]
  for (const [, answer] of answers) {
    const state = checks(answer)
    await expect(parseSource(body, source('xtracker'), now, limits, state)).rejects.toMatchObject({ code: 'AUTHOR_CHECK_FAILED' })
    expect(state.rejected.size).toBe(0)
  }
  const state = checks(url => idOf(url) === '2' ? Promise.resolve(attribution('elonmusk')) : Promise.reject(new Error('reset')))
  const partial = await parseSource(body, source('xtracker'), now, limits, state)
  expect(partial.articles.map(item => item.url)).toEqual(['https://x.com/elonmusk/status/2'])
  expect(state.rejected.size).toBe(0)
  await expect(parseSource(body, { ...source('xtracker'), url: 'https://example.com/other' }, now, limits, unused())).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
})

it('adds the recent post window only to XTracker requests', () => {
  expect(sourceRequestUrl(source('feed'), now, 3)).toBe(addresses.feed)
  expect(new URL(sourceRequestUrl(source('xtracker'), now, 3)).searchParams.get('startDate')).toBe('2026-11-01T00:00:00.000Z')
  expect(xtrackerHandle(addresses.xtracker)).toBe('elonmusk')
  expect(xtrackerHandle(addresses.feed)).toBeUndefined()
})

it('selects the feed decoder and rejects an unknown kind', async () => {
  const xml = '<rss version="2.0"><channel><title>News</title><item><title>新品</title><link>https://example.com/a</link></item></channel></rss>'
  await expect(parseSource(xml, source('feed'), now, limits, unused())).resolves.toMatchObject({ articles: [{ title: '新品' }] })
  await expect(parseSource(xml, { ...source('feed'), kind: 'unknown' as NewsSourceKind }, now, limits, unused())).rejects.toThrow()
})
