/** Real Cordis loading exposes one shared library to tools and remote callers. */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import Web from '@deepseek-ai/dsh-web'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import News from '../src/index.ts'
import { NewsRuntime } from '../src/runtime.ts'
import type { NewsArticle, NewsArticleId, NewsSnapshot } from '../src/types.ts'

it('loads configured news tools, streams changes and removes registrations on unload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-loader-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(Storage); await ctx.plugin(JsonStorage, { root: dir }); await ctx.plugin(StorageDomain, { backend: 'json' }); await ctx.plugin(Web)
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include; ctx.loader.builtins.news = News
  const file = join(dir, 'cordis.yml')
  await writeFile(file, JSON.stringify([{ id: 'news', name: 'cordis:news', config: { sources: [], autoRefresh: false,
    intervalMinutes: 30, timeZone: 'Asia/Shanghai', maxArticles: 100, maxItemsPerFeed: 10, maxContentChars: 1000,
    maxFeedBytes: 2000000, fetchTimeoutMs: 20000, watchIntervalSeconds: 30, postLookbackDays: 3, maxAuthorChecks: 10,
    maxArchivedArticles: 0, dshHome: dir } }]))
  const include = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } }); await ctx.loader.await()
  await ctx.loader.resolve(include).subtree!.resolve('news').fiber!.await()
  expect(ctx.news).toBeDefined()
  expect(ctx.tools.get('news_refresh')).toBeDefined()
  expect(ctx.tools.get('news_list')).toBeDefined()
  expect(ctx.tools.get('news_read')).toBeDefined()
  const query = { day: 'all' as const, sourceId: '', category: '', search: '', offset: 0, limit: 20 }
  const abort = new AbortController()
  const iterator = ctx.news.watch(query, abort.signal)[Symbol.asyncIterator]()
  const first = await iterator.next(); if (first.done) throw new Error('Stream ended early'); expect(first.value.totalStored).toBe(0)
  const changed = iterator.next()
  const before = await ctx.news.list(query)
  await ctx.news.save({ ...before.settings, intervalMinutes: 15 })
  const update = await changed; if (update.done) throw new Error('Stream ended early'); expect(update.value.settings.intervalMinutes).toBe(15)
  const next = iterator.next(); abort.abort(); expect((await next).done).toBe(true)
  await ctx.loader.resolve(include).subtree!.resolve('news').fiber!.dispose()
  expect(ctx.tools.get('news_list')).toBeUndefined()
})

async function mountedPostSource(overrides: Partial<WebFetchResult> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'news-posts-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(Storage); await ctx.plugin(JsonStorage, { root: dir }); await ctx.plugin(StorageDomain, { backend: 'json' }); await ctx.plugin(Web)
  ctx.effect(() => ctx.web.registerFetchProvider({ id: 'recorded', available: () => true, fetch: async request => ({ statusCode: 200, url: request.url, truncated: false, body: { kind: 'text', content: JSON.stringify({ data: [
    { date: '2026-11-03T19:00:40-05:00', text: 'A statement in full', image_url: 'https://media-cdn.rollcall.com/1.jpg', post_url: 'https://truthsocial.com/@realDonaldTrump/posts/1' },
  ] }) }, ...overrides }) }))
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include; ctx.loader.builtins.news = News
  const file = join(dir, 'cordis.yml')
  await writeFile(file, JSON.stringify([{ id: 'news', name: 'cordis:news', config: { autoRefresh: false, intervalMinutes: 30, timeZone: 'Asia/Shanghai', maxArticles: 100, maxItemsPerFeed: 10, maxContentChars: 1000,
    maxFeedBytes: 2000000, fetchTimeoutMs: 20000, watchIntervalSeconds: 30, postLookbackDays: 3, maxAuthorChecks: 10,
    maxArchivedArticles: 0, dshHome: dir,
    sources: [{ id: 'trump', kind: 'factbase', name: '特朗普 Truth Social', speaker: '特朗普', url: 'https://rollcall.com/wp-json/factbase/v1/twitter', category: '人物发言', enabled: true }] } }]))
  const include = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } }); await ctx.loader.await()
  await ctx.loader.resolve(include).subtree!.resolve('news').fiber!.await()
  const agent = await harness.create(SessionId('news-collector-test'))
  let ordinal = 0
  const call = async (name: string, args: object) => {
    const result = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId(`call-${++ordinal}`), name, arguments: JSON.stringify(args) }] })
    return result.results[0]!.result
  }
  const text = async (name: string, args: object) => {
    const block = (await call(name, args)).content.find(item => item.type === 'text')
    if (block?.type !== 'text') throw new Error('Missing tool result text')
    return JSON.parse(block.text) as NewsSnapshot & NewsArticle
  }
  return { ctx, call, text, dir }
}

it('collects a configured post source and shows its speaker and image to the model', async () => {
  const { text } = await mountedPostSource()
  const refreshed = await text('news_refresh', {})
  expect(refreshed.sources[0]).toMatchObject({ state: 'succeeded', added: 1 })
  const listed = await text('news_list', { day: 'all', search: 'statement', source_id: 'trump', category: '人物发言', offset: 0, limit: 5 })
  expect(listed.rows).toMatchObject([{ speaker: '特朗普', imageUrl: 'https://media-cdn.rollcall.com/1.jpg', publishedAt: '2026-11-04T00:00:40.000Z' }])
  const article = await text('news_read', { article_id: listed.rows[0]!.id })
  expect(article).toMatchObject({ content: 'A statement in full', speaker: '特朗普' })
  expect((await text('news_list', {})).query).toMatchObject({ day: 'published-today', limit: 20 })
})

it('reports collection failures to tools and remote callers with stable reasons', async () => {
  const { ctx, call, text } = await mountedPostSource({ statusCode: 503 })
  expect((await text('news_refresh', {})).sources[0]).toMatchObject({ state: 'failed', errorCode: 'HTTP_ERROR' })
  await expect(ctx.news.read(brandString<NewsArticleId>('news-missing'))).rejects.toMatchObject({ details: { reason: 'NOT_FOUND' } })
  expect((await call('news_read', { article_id: 'news-missing' })).isError).toBe(true)
  const read = vi.spyOn(NewsRuntime.prototype, 'read').mockImplementationOnce(() => { throw new Error('unexpected') })
  await expect(ctx.news.read(brandString<NewsArticleId>('news-missing'))).rejects.toThrow('unexpected')
  read.mockRestore()
})

it('saves an article image below the harness home through the shipped remote methods', async () => {
  // A numeric host keeps address resolution off the network.
  const address = 'https://93.184.216.34/1.jpg'
  const { ctx, text, dir } = await mountedPostSource({ body: { kind: 'text', content: JSON.stringify({ data: [
    { date: '2026-11-03T19:00:40-05:00', text: 'A statement in full', image_url: address, post_url: 'https://truthsocial.com/@realDonaldTrump/posts/1' },
  ] }) } })
  const image = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0])))
  onTestFinished(() => { image.mockRestore() })
  await text('news_refresh', {})
  const { id } = (await text('news_list', { day: 'all' })).rows[0]!
  expect((await ctx.news.prepare(id)).materials.images).toMatchObject([{ url: address, line: 0 }])
  await expect(ctx.news.image(id, address)).resolves.toMatch(/^data:image\/jpeg;base64,/u)
  await expect(readdir(join(dir, 'news-images', id))).resolves.toHaveLength(1)
  await expect(ctx.news.image(id, 'https://93.184.216.34/other.jpg')).rejects.toMatchObject({ details: { reason: 'NOT_FOUND' } })
  expect(image).toHaveBeenCalledOnce()
})

it('closes storage when first-run settings cannot be saved', async () => {
  const initialize = vi.spyOn(NewsRuntime.prototype, 'initialize').mockRejectedValueOnce(new Error('disk full'))
  const dispose = vi.spyOn(NewsRuntime.prototype, 'dispose')
  onTestFinished(() => { initialize.mockRestore(); dispose.mockRestore() })
  const { call } = await mountedPostSource()
  await vi.waitFor(() => { expect(dispose).toHaveBeenCalled() })
  expect((await call('news_list', {})).isError).toBe(true)
})
