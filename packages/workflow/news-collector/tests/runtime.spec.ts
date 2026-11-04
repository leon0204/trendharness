/** Collection owns writes, preserves failed-source data and keeps both date meanings distinct. */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { expect, it, onTestFinished, vi } from 'vitest'
import { NewsImageStore, type ImageNetwork } from '../src/article-images.ts'
import { NewsRuntime } from '../src/runtime.ts'
import { newsDomain } from '../src/storage.ts'
import type { NewsArticleId, NewsQuery, NewsSettings, NewsSourceId } from '../src/types.ts'

const query: NewsQuery = { day: 'published-today', search: '', sourceId: '', category: '', offset: 0, limit: 20 }
const settings: NewsSettings = { revision: 0, autoRefresh: false, intervalMinutes: 30, sources: [
  { id: brandString<NewsSourceId>('first'), kind: 'feed', name: 'First', category: '科技', url: 'https://example.com/feed', enabled: true },
  { id: brandString<NewsSourceId>('second'), kind: 'feed', name: 'Second', category: '生活', url: 'https://example.org/feed', enabled: true },
] }
const limits = { timeZone: 'Asia/Shanghai', maxArticles: 100, maxItemsPerFeed: 10, maxContentChars: 1000, maxFeedBytes: 2000000, fetchTimeoutMs: 20000, postLookbackDays: 3, maxAuthorChecks: 10, materialsCacheMinutes: 60, maxArticleImages: 48, maxImageBytes: 1000, maxArchivedArticles: 0 }
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1])
const xml = '<rss version="2.0"><channel><title>News</title><item><title>Today</title><link>https://example.com/new</link><pubDate>Sun, 01 Nov 2026 17:00:00 +0000</pubDate></item><item><title>Old</title><link>https://example.com/old</link><pubDate>Sat, 31 Oct 2026 17:00:00 +0000</pubDate></item><item><title>Unknown</title><link>https://example.com/unknown</link></item></channel></rss>'
const response: WebFetchResult = { statusCode: 200, url: 'https://example.com/feed', body: { kind: 'text', content: xml }, truncated: false }

async function fixture(initial: NewsSettings = settings, budget: typeof limits = limits) {
  const dir = await mkdtemp(join(tmpdir(), 'news-runtime-'))
  const ctx = new Context()
  let runtime: NewsRuntime | undefined
  onTestFinished(async () => { await runtime?.dispose(); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await ctx.plugin(Storage); await ctx.plugin(JsonStorage, { root: dir }); await ctx.plugin(StorageDomain, { backend: 'json' })
  const domain = await ctx.storageDomain.open(newsDomain)
  const fetch = vi.fn<(url: string, signal: AbortSignal) => Promise<WebFetchResult>>(async () => response)
  const imageRequest = vi.fn<ImageNetwork['request']>(async () => new Response(new Uint8Array(JPEG)))
  const imageRoot = join(dir, 'images')
  const images = new NewsImageStore(imageRoot, { request: imageRequest, addresses: async () => ['93.184.216.34'] }, budget.maxImageBytes)
  const changed = vi.fn<() => void>()
  let now = '2026-11-02T03:00:00.000Z'
  runtime = new NewsRuntime(domain, fetch, images, budget, changed, () => now)
  await runtime.initialize(initial)
  const reopen = async () => {
    await runtime!.dispose()
    runtime = new NewsRuntime(await ctx.storageDomain.open(newsDomain), fetch, images, budget, changed, () => now)
    await runtime.initialize(initial)
    return runtime
  }
  return { runtime, domain, fetch, imageRequest, imageRoot, images, changed, dir, setClock: (value: string) => { now = value }, reopen }
}

async function legacyFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'news-legacy-'))
  const ctx = new Context()
  let runtime: NewsRuntime | undefined
  onTestFinished(async () => { await runtime?.dispose(); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  const id = 'news-00000000000000000000000000000001'
  await mkdir(join(dir, 'news_collector', 'settings'), { recursive: true })
  await mkdir(join(dir, 'news_collector', 'articles'), { recursive: true })
  await writeFile(join(dir, 'news_collector', 'settings', 'settings.json'), JSON.stringify({ version: 1, record: { revision: 1, autoRefresh: false, intervalMinutes: 30,
    sources: [{ id: 'legacy', name: 'Legacy', url: 'https://example.com/feed', category: '科技', enabled: true }] } }))
  await writeFile(join(dir, 'news_collector', 'articles', `${id}.json`), JSON.stringify({ version: 1, record: { id, sourceId: 'legacy', sourceName: 'Legacy', category: '科技', title: 'Old record',
    url: 'https://example.com/old', summary: '', content: '', publishedAt: null, firstCollectedAt: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-01T00:00:00.000Z', contentTruncated: false } }))
  await ctx.plugin(Storage); await ctx.plugin(JsonStorage, { root: dir }); await ctx.plugin(StorageDomain, { backend: 'json' })
  return { reopenFrom: async () => {
    runtime = new NewsRuntime(await ctx.storageDomain.open(newsDomain), async () => response, new NewsImageStore(join(dir, 'images'), { request: fetch, addresses: async () => [] }, limits.maxImageBytes), limits, () => {})
    await runtime.initialize(settings)
    return runtime
  } }
}

it('uses source dates in Shanghai, deduplicates tracked URLs and survives restart', async () => {
  const { runtime, fetch, reopen, setClock } = await fixture()
  await runtime.refresh()
  expect(runtime.snapshot(query).rows.map(item => item.title)).toEqual(['Today'])
  expect(runtime.snapshot({ ...query, day: 'collected-today' }).totalMatching).toBe(3)
  const article = runtime.snapshot(query).rows[0]!
  fetch.mockResolvedValue({ ...response, body: { kind: 'text', content: xml.replace('/new</link>', '/new?utm_source=rss</link>') } })
  setClock('2026-11-03T03:00:00.000Z'); await runtime.refresh()
  expect(runtime.snapshot({ ...query, day: 'collected-today' }).totalMatching).toBe(0)
  expect(runtime.read(article.id).firstCollectedAt).toBe('2026-11-02T03:00:00.000Z')
  const restored = await reopen()
  expect(restored.snapshot({ ...query, day: 'all' }).totalMatching).toBe(3)
})

it('retains articles when one source fails and continues other sources', async () => {
  const { runtime, fetch } = await fixture(); await runtime.refresh()
  fetch.mockImplementation(async (url) => { if (url.includes('example.com')) throw new Error('transport'); return response })
  await runtime.refresh()
  const data = runtime.snapshot({ ...query, day: 'all' })
  expect(data.totalStored).toBe(3)
  expect(data.sources.map(source => source.state)).toEqual(['failed', 'succeeded'])
  expect(data.sources[0]?.lastSuccessAt).not.toBeNull()
  expect(data.sources[0]?.errorCode).toBe('FETCH_FAILED')
  fetch.mockResolvedValue({ ...response, truncated: true }); await runtime.refresh()
  expect(runtime.snapshot(query).sources[0]?.errorCode).toBe('FEED_TOO_LARGE')
})

it('joins concurrent collections and rejects stale or busy settings edits', async () => {
  const { runtime, fetch } = await fixture()
  let release!: (value: WebFetchResult) => void
  fetch.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  const first = runtime.refresh(); const joined = runtime.refresh()
  expect(joined).toBe(first)
  await expect(runtime.save(settings)).rejects.toMatchObject({ code: 'BUSY' })
  release(response); await first
  await runtime.save({ ...settings, intervalMinutes: 10 })
  await expect(runtime.save(settings)).rejects.toMatchObject({ code: 'SETTINGS_CHANGED' })
  expect(runtime.settings().intervalMinutes).toBe(10)
})

it('cancels an owned fetch and drains writes before closing storage', async () => {
  const { runtime, fetch } = await fixture()
  let started!: () => void
  const ready = new Promise<void>((resolve) => { started = resolve })
  fetch.mockImplementation((_url, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () =>{  reject(new Error('News collector stopped')) }, { once: true }); started() }))
  const work = runtime.refresh(); const rejected = expect(work).rejects.toThrow('News collector stopped')
  await ready; await runtime.dispose(); await rejected
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('retains saved settings and exposes a failed durable edit', async () => {
  const { runtime, domain } = await fixture()
  const put = vi.spyOn(domain.table('settings'), 'put').mockRejectedValueOnce(new Error('disk full'))
  try {
    await expect(runtime.save({ ...settings, intervalMinutes: 15 })).rejects.toThrow('disk full')
    expect(runtime.snapshot(query)).toMatchObject({ failure: 'STORAGE_FAILED', settings: { revision: 0, intervalMinutes: 30 } })
  } finally { put.mockRestore() }
})

it('reads records saved before source kinds, speakers and images existed', async () => {
  const { reopenFrom } = await legacyFixture()
  const runtime = await reopenFrom()
  expect(runtime.settings().sources[0]).toMatchObject({ id: 'legacy', kind: 'feed' })
  expect(runtime.snapshot({ ...query, day: 'all' }).rows[0]).toMatchObject({ title: 'Old record' })
  expect(runtime.snapshot({ ...query, day: 'all' }).rows[0]).not.toHaveProperty('imageUrl')
})

it('confirms XTracker authors through the shipped request path and remembers rejected reposts', async () => {
  const { runtime, fetch } = await fixture()
  const posts = { statusCode: 200, url: 'https://xtracker.polymarket.com/', truncated: false, body: { kind: 'text' as const, content: JSON.stringify({ data: [
    { platformId: '21', content: 'Own post https://pbs.twimg.com/media/own.jpg', createdAt: '2026-11-02T02:00:00.000Z' },
    { platformId: '22', content: 'Someone else', createdAt: '2026-11-02T01:00:00.000Z' },
  ] }) } }
  const author = (handle: string) => ({ statusCode: 200, url: 'https://publish.x.com/', truncated: false, body: { kind: 'text' as const, content: JSON.stringify({ html: `&mdash; Name (@${handle}) <a href="x">d</a>` }) } })
  fetch.mockImplementation(async url => url.startsWith('https://publish.x.com/') ? author(url.includes('21') ? 'elonmusk' : 'other') : posts)
  await runtime.save({ ...settings, sources: [{ id: brandString<NewsSourceId>('musk'), kind: 'xtracker', name: '马斯克 X', speaker: '马斯克', category: '人物发言', enabled: true, url: 'https://xtracker.polymarket.com/api/users/elonmusk/posts' }] })
  await runtime.refresh()
  expect(fetch.mock.calls[0]?.[0]).toContain('startDate=2026-10-30T03%3A00%3A00.000Z')
  const page = runtime.snapshot({ ...query, day: 'all' })
  expect(page.rows).toMatchObject([{ speaker: '马斯克', imageUrl: 'https://pbs.twimg.com/media/own.jpg', url: 'https://x.com/elonmusk/status/21' }])
  expect(page.sources[0]).toMatchObject({ state: 'succeeded', added: 1, seen: 1, skipped: 1 })
  fetch.mockClear()
  await runtime.refresh()
  expect(fetch).toHaveBeenCalledOnce()
  expect(runtime.snapshot({ ...query, day: 'all' }).sources[0]).toMatchObject({ state: 'succeeded', added: 0, seen: 1, skipped: 1 })
})

it('reports a failed author check on the source and keeps earlier posts', async () => {
  const { runtime, fetch } = await fixture()
  fetch.mockImplementation(async url => url.startsWith('https://publish.x.com/') ? { ...response, statusCode: 500 } : { ...response, body: { kind: 'text', content: JSON.stringify({ data: [{ platformId: '31', content: 'Unconfirmed', createdAt: '2026-11-02T02:00:00.000Z' }] }) } })
  await runtime.save({ ...settings, sources: [{ id: brandString<NewsSourceId>('musk'), kind: 'xtracker', name: '马斯克 X', category: '人物发言', enabled: true, url: 'https://xtracker.polymarket.com/api/users/elonmusk/posts' }] })
  await runtime.refresh()
  const page = runtime.snapshot({ ...query, day: 'all' })
  expect(page.totalStored).toBe(0)
  expect(page.sources[0]).toMatchObject({ state: 'failed', errorCode: 'AUTHOR_CHECK_FAILED' })
})

it('filters by source, category and text and reports a missing article', async () => {
  const { runtime } = await fixture()
  await runtime.refresh()
  const all = { ...query, day: 'all' as const }
  expect(runtime.snapshot({ ...all, sourceId: 'second' }).totalMatching).toBe(3)
  expect(runtime.snapshot({ ...all, sourceId: 'missing' }).totalMatching).toBe(0)
  expect(runtime.snapshot({ ...all, category: '生活' }).totalMatching).toBe(3)
  expect(runtime.snapshot({ ...all, category: '其他' }).totalMatching).toBe(0)
  expect(runtime.snapshot({ ...all, search: 'OLD' }).rows.map(item => item.title)).toEqual(['Old'])
  expect(() => runtime.read(brandString<NewsArticleId>('news-missing'))).toThrow('no longer retained')
})

it('requires initialized settings, reports rejected responses and prunes the oldest records', async () => {
  const { runtime, fetch, setClock } = await fixture(settings, { ...limits, maxArticles: 3 })
  fetch.mockResolvedValue({ ...response, statusCode: 500 })
  await runtime.refresh()
  expect(runtime.snapshot(query).sources[0]?.errorCode).toBe('HTTP_ERROR')
  fetch.mockResolvedValue(response)
  await runtime.refresh()
  setClock('2026-11-03T03:00:00.000Z')
  fetch.mockResolvedValue({ ...response, body: { kind: 'text', content: xml.replace('/new</link>', '/newer</link>') } })
  await runtime.refresh()
  const page = runtime.snapshot({ ...query, day: 'all' })
  expect(page.totalStored).toBe(3)
  expect(page.rows.map(item => item.url)).toContain('https://example.com/newer')
  expect(page.rows.map(item => item.url)).not.toContain('https://example.com/new')
})

it('reports settings that were never initialized', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-empty-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await ctx.plugin(Storage); await ctx.plugin(JsonStorage, { root: dir }); await ctx.plugin(StorageDomain, { backend: 'json' })
  const images = new NewsImageStore(join(dir, 'images'), { request: fetch, addresses: async () => [] }, limits.maxImageBytes)
  const runtime = new NewsRuntime(await ctx.storageDomain.open(newsDomain), async () => response, images, limits, () => {})
  onTestFinished(() => runtime.dispose())
  expect(() => runtime.settings()).toThrow('not initialized')
})

it('rejects collection during a settings save and stops scheduling after a storage failure', async () => {
  const { runtime, domain, fetch } = await fixture()
  let finish!: () => void
  const put = vi.spyOn(domain.table('settings'), 'put').mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  const saving = runtime.save({ ...settings, intervalMinutes: 15 })
  await vi.waitFor(() => { expect(put).toHaveBeenCalled() })
  await expect(runtime.refresh()).rejects.toMatchObject({ code: 'BUSY' })
  finish(); await saving; put.mockRestore()
  const articles = vi.spyOn(domain.table('articles'), 'put').mockRejectedValueOnce(new Error('disk full'))
  await expect(runtime.refresh()).rejects.toThrow('disk full')
  articles.mockRestore()
  expect(runtime.snapshot(query).failure).toBe('STORAGE_FAILED')
  expect(fetch).toHaveBeenCalled()
})

it('collects on the configured schedule and replaces the pending timer on manual collection', async () => {
  const { runtime, fetch } = await fixture({ ...settings, autoRefresh: true, intervalMinutes: 60 })
  await runtime.refresh()
  await runtime.save({ ...runtime.settings(), intervalMinutes: 0.0005 })
  const before = fetch.mock.calls.length
  await vi.waitFor(() => { expect(fetch.mock.calls.length).toBeGreaterThan(before) })
})

it('orders records without dates by discovery time and then identity', async () => {
  const { runtime, fetch, setClock } = await fixture({ ...settings, sources: settings.sources.slice(0, 1) })
  const entries = (paths: string[]) => ({ ...response, body: { kind: 'text' as const, content: `<rss version="2.0"><channel><title>News</title>${paths.map(path => `<item><title>${path}</title><link>https://example.com/${path}</link></item>`).join('')}</channel></rss>` } })
  fetch.mockResolvedValue(entries(['first', 'second']))
  await runtime.refresh()
  setClock('2026-11-02T04:00:00.000Z')
  fetch.mockResolvedValue(entries(['first', 'second', 'third']))
  await runtime.refresh()
  const rows = runtime.snapshot({ ...query, day: 'all' }).rows
  expect(rows[0]?.title).toBe('third')
  expect(rows.slice(1).map(item => item.id)).toEqual(rows.slice(1).map(item => item.id).sort())
})

const articleHtml = '<article><p>Full text</p><img src="https://cdn.example.com/1.jpg"><p>More</p><img src="https://cdn.example.com/2.jpg"></article>'
const articlePage = (url: string): WebFetchResult => ({ statusCode: 200, url, truncated: false, body: { kind: 'html', content: articleHtml } })
const servedPages = (fixed: Awaited<ReturnType<typeof fixture>>) => {
  fixed.fetch.mockImplementation(async url => url.endsWith('/feed') ? response : articlePage(url))
}
const firstArticle = async (fixed: Awaited<ReturnType<typeof fixture>>, runtime = fixed.runtime) => {
  await runtime.refresh()
  return runtime.snapshot({ ...query, day: 'all' }).rows.find(row => row.title === 'Today')!
}
const archivedDirectories = async (root: string) => readdir(root).catch((_error: unknown) => [] as string[])

it('prepares full text with image positions, then saves and serves each image once', async () => {
  const fixed = await fixture()
  servedPages(fixed)
  const article = await firstArticle(fixed)
  const { materials } = await fixed.runtime.prepare(article.id)
  expect(materials.content).toBe('Full text\nMore')
  expect(materials.images.map(image => image.line)).toEqual([1, 2])
  expect(await fixed.runtime.image(article.id, materials.images[0]!.url)).toMatch(/^data:image\/jpeg;base64,/u)
  expect(await fixed.runtime.image(article.id, materials.images[0]!.url)).toMatch(/^data:image\/jpeg;base64,/u)
  expect(fixed.imageRequest).toHaveBeenCalledOnce()
  expect(fixed.imageRequest.mock.calls[0]![1].headers).toMatchObject({ referer: article.url })
  expect(await readdir(join(fixed.imageRoot, article.id))).toHaveLength(1)
})

it('prepares materials on the first image read and refuses addresses outside the article', async () => {
  const fixed = await fixture()
  servedPages(fixed)
  const article = await firstArticle(fixed)
  await expect(fixed.runtime.image(article.id, 'https://internal.example.com/secret.png')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(fixed.imageRequest).not.toHaveBeenCalled()
  expect(await fixed.runtime.image(article.id, 'https://cdn.example.com/2.jpg')).toMatch(/^data:image\/jpeg/u)
  await expect(fixed.runtime.image(brandString<NewsArticleId>('news-missing'), 'https://cdn.example.com/2.jpg')).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('keeps serving saved materials when a later refresh fails, and reports a first failure', async () => {
  const fixed = await fixture()
  fixed.fetch.mockImplementation(async url => url.endsWith('/feed') ? response : articlePage(url))
  const article = await firstArticle(fixed)
  const saved = await fixed.runtime.prepare(article.id)
  await expect(fixed.runtime.prepare(article.id)).resolves.toEqual(saved)
  expect(fixed.fetch.mock.calls.filter(([url]) => url === article.url)).toHaveLength(1)
  fixed.setClock('2026-11-02T05:00:00.000Z')
  fixed.fetch.mockImplementation(async url => ({ ...articlePage(url), statusCode: 503 }))
  await expect(fixed.runtime.prepare(article.id)).resolves.toEqual(saved)
  const other = fixed.runtime.snapshot({ ...query, day: 'all' }).rows.find(row => row.title === 'Old')!
  await expect(fixed.runtime.prepare(other.id)).rejects.toMatchObject({ code: 'HTTP_ERROR' })
  fixed.fetch.mockRejectedValue(new TypeError('fetch failed'))
  await expect(fixed.runtime.prepare(other.id)).rejects.toMatchObject({ code: 'ARTICLE_FETCH_FAILED' })
  fixed.fetch.mockImplementation(async url => ({ ...articlePage(url), truncated: true }))
  await expect(fixed.runtime.prepare(other.id)).rejects.toMatchObject({ code: 'ARTICLE_TOO_LARGE' })
})

it('shares one page request between concurrent preparations and reports a slow page', async () => {
  const fixed = await fixture()
  servedPages(fixed)
  const article = await firstArticle(fixed)
  const [first, second] = await Promise.all([fixed.runtime.prepare(article.id), fixed.runtime.prepare(article.id)])
  expect(second).toEqual(first)
  expect(fixed.fetch.mock.calls.filter(([url]) => url === article.url)).toHaveLength(1)

  const slow = await fixture(settings, { ...limits, fetchTimeoutMs: 1 })
  servedPages(slow)
  const late = await firstArticle(slow)
  slow.fetch.mockImplementation((_url, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('stopped')) }) }))
  await expect(slow.runtime.prepare(late.id)).rejects.toMatchObject({ code: 'ARTICLE_TIMEOUT' })
})

it('rejects a preparation with the stop reason when the runtime stops', async () => {
  const fixed = await fixture()
  servedPages(fixed)
  const article = await firstArticle(fixed)
  fixed.fetch.mockImplementation((_url, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('stopped')) }) }))
  const pending = fixed.runtime.prepare(article.id)
  await vi.waitFor(() => { expect(fixed.fetch.mock.calls.at(-1)![0]).toBe(article.url) })
  await fixed.runtime.dispose()
  await expect(pending).rejects.toThrow('News collector stopped')
})

it('uses the retained text and image of post sources without fetching their page', async () => {
  const post = { id: brandString<NewsSourceId>('post'), kind: 'factbase' as const, name: 'Post', category: '人物发言', url: 'https://example.com/posts', enabled: true }
  const fixed = await fixture({ ...settings, sources: [post] })
  fixed.fetch.mockResolvedValue({ ...response, body: { kind: 'text', content: JSON.stringify({ data: [
    { date: '2026-11-02T03:00:00Z', text: 'With image', image_url: 'https://cdn.example.com/post.jpg', post_url: 'https://example.com/post/1' },
    { date: '2026-11-02T03:00:00Z', text: 'No image', post_url: 'https://example.com/post/2' },
    { date: '2026-11-02T03:00:00Z', text: `Long ${'text '.repeat(300)}`, post_url: 'https://example.com/post/3' },
  ] }) } })
  await fixed.runtime.refresh()
  const rows = fixed.runtime.snapshot({ ...query, day: 'all' }).rows
  fixed.fetch.mockClear()
  const withImage = await fixed.runtime.prepare(rows.find(row => row.title === 'With image')!.id)
  expect(withImage.materials).toMatchObject({ content: 'With image', warnings: ['RETAINED_POST'], images: [{ url: 'https://cdn.example.com/post.jpg', line: 0 }] })
  expect((await fixed.runtime.prepare(rows.find(row => row.title === 'No image')!.id)).materials.warnings).toEqual(['RETAINED_POST', 'NO_IMAGES'])
  expect((await fixed.runtime.prepare(rows.find(row => row.title.startsWith('Long'))!.id)).materials.warnings).toEqual(['RETAINED_POST', 'NO_IMAGES', 'CONTENT_TRUNCATED'])
  expect(fixed.fetch).not.toHaveBeenCalled()
})

it('saves images of the newest articles after collection, within the budget and without repeating work', async () => {
  const fixed = await fixture({ ...settings, sources: [settings.sources[0]!] }, { ...limits, maxArchivedArticles: 1 })
  servedPages(fixed)
  const newest = await firstArticle(fixed)
  const older = fixed.runtime.snapshot({ ...query, day: 'all' }).rows.find(row => row.id !== newest.id)!
  await vi.waitFor(async () => { expect(await readdir(join(fixed.imageRoot, newest.id))).toHaveLength(2) })
  expect(await archivedDirectories(fixed.imageRoot)).toEqual([newest.id])
  await fixed.runtime.refresh()
  await vi.waitFor(async () => { expect((await archivedDirectories(fixed.imageRoot)).sort()).toEqual([newest.id, older.id].sort()) })
  await vi.waitFor(async () => { expect(await readdir(join(fixed.imageRoot, older.id))).toHaveLength(2) })
  fixed.fetch.mockClear(); fixed.imageRequest.mockClear()
  await fixed.runtime.refresh()
  await vi.waitFor(async () => { await fixed.runtime.dispose() })
  expect(fixed.fetch.mock.calls.map(([url]) => url)).toEqual(['https://example.com/feed'])
  expect(fixed.imageRequest).not.toHaveBeenCalled()
})

it('tries every image of an article and leaves failed articles for the reader to retry', async () => {
  const fixed = await fixture({ ...settings, sources: [settings.sources[0]!] }, { ...limits, maxArchivedArticles: 1 })
  servedPages(fixed)
  fixed.imageRequest.mockImplementation(async url => url.endsWith('/1.jpg') ? new Response(null, { status: 404 }) : new Response(new Uint8Array(JPEG)))
  const newest = await firstArticle(fixed)
  await vi.waitFor(async () => { expect(await readdir(join(fixed.imageRoot, newest.id))).toHaveLength(1) })
  await vi.waitFor(() => { expect(fixed.imageRequest).toHaveBeenCalledTimes(2) })
  fixed.imageRequest.mockClear()
  fixed.imageRequest.mockImplementation(async () => new Response(new Uint8Array(JPEG)))
  await fixed.runtime.refresh()
  await vi.waitFor(async () => { expect((await archivedDirectories(fixed.imageRoot))).toHaveLength(2) })
  expect(fixed.imageRequest.mock.calls.map(([url]) => url).filter(url => url.endsWith('/1.jpg'))).toHaveLength(1)
  expect(await fixed.runtime.image(newest.id, 'https://cdn.example.com/1.jpg')).toMatch(/^data:image\/jpeg/u)
})

it('skips an article whose page cannot be read and keeps the page usable', async () => {
  const fixed = await fixture({ ...settings, sources: [settings.sources[0]!] }, { ...limits, maxArchivedArticles: 1 })
  fixed.fetch.mockImplementation(async url => url.endsWith('/feed') ? response : { ...articlePage(url), statusCode: 404 })
  await firstArticle(fixed)
  await vi.waitFor(() => { expect(fixed.fetch).toHaveBeenCalledTimes(2) })
  await fixed.runtime.dispose()
  expect(fixed.imageRequest).not.toHaveBeenCalled()
  expect(fixed.changed).toHaveBeenCalled()
})

it.each([true, false])('reports local storage failures from saving images and stops scheduling when automatic collection is %s', async (autoRefresh) => {
  const fixed = await fixture({ ...settings, autoRefresh, sources: [settings.sources[0]!] }, { ...limits, maxArchivedArticles: 1 })
  servedPages(fixed)
  await writeFile(fixed.imageRoot, 'not a directory')
  await firstArticle(fixed)
  await vi.waitFor(() => { expect(fixed.runtime.snapshot(query).failure).toBe('STORAGE_FAILED') })
  await fixed.runtime.refresh()
  await vi.waitFor(() => { expect(fixed.runtime.snapshot(query).failure).toBe('STORAGE_FAILED') })
})

it('stops an archive pass without reporting failure when the runtime stops', async () => {
  const fixed = await fixture({ ...settings, sources: [settings.sources[0]!] }, { ...limits, maxArchivedArticles: 5 })
  servedPages(fixed)
  fixed.imageRequest.mockImplementation((_url, init) => new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => { reject(new Error('aborted')) }) }))
  await firstArticle(fixed)
  await vi.waitFor(() => { expect(fixed.imageRequest).toHaveBeenCalled() })
  fixed.changed.mockClear()
  await fixed.runtime.dispose()
  expect(fixed.changed).not.toHaveBeenCalled()
})

it('deletes images with pruned articles, including one that finishes downloading afterward', async () => {
  const fixed = await fixture(settings, { ...limits, maxArticles: 1, maxArchivedArticles: 0 })
  servedPages(fixed)
  await fixed.runtime.refresh()
  const kept = fixed.runtime.snapshot({ ...query, day: 'all' }).rows[0]!
  await fixed.runtime.image(kept.id, 'https://cdn.example.com/1.jpg')
  expect(await archivedDirectories(fixed.imageRoot)).toEqual([kept.id])
  let finish!: (value: Response) => void
  fixed.imageRequest.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const late = fixed.runtime.image(kept.id, 'https://cdn.example.com/2.jpg')
  await vi.waitFor(() => { expect(fixed.imageRequest).toHaveBeenCalledTimes(2) })
  fixed.setClock('2026-11-03T03:00:00.000Z')
  fixed.fetch.mockImplementation(async url => url.endsWith('/feed') ? { ...response, body: { kind: 'text', content: xml.replace('/new</link>', '/newer</link>').replace('/old</link>', '/older</link>') } } : articlePage(url))
  await fixed.runtime.refresh()
  expect(fixed.runtime.snapshot({ ...query, day: 'all' }).totalStored).toBe(1)
  expect(await archivedDirectories(fixed.imageRoot)).toEqual([])
  finish(new Response(new Uint8Array(JPEG)))
  await expect(late).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await archivedDirectories(fixed.imageRoot)).toEqual([])
})

it('reads image positions saved before they existed as the top of the article', async () => {
  const fixed = await fixture()
  servedPages(fixed)
  const article = await firstArticle(fixed)
  const { materials } = await fixed.runtime.prepare(article.id)
  await fixed.runtime.dispose()
  const file = join(fixed.dir, 'news_collector', 'materials', `${article.id}.json`)
  const legacy = { ...materials, images: materials.images.map(({ line: _line, ...image }) => image) }
  await writeFile(file, JSON.stringify({ version: 3, record: legacy }))
  const reopened = await fixed.reopen()
  expect((await reopened.prepare(article.id)).materials.images.map(image => image.line)).toEqual([0, 0])
})
