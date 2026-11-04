// @vitest-environment jsdom
/** News providers retain Cordis namespace access and dispose with the page plugin. */
import { Context, Service } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import * as Resources from '@deepseek-ai/dsh-client-resources/client'
import type { NewsArticleRow, NewsArticleId, NewsSnapshot, NewsSourceId } from '@deepseek-ai/dsh-news-collector/client'
import { apply, inject } from '../src/client/index.ts'
import type { NewsActions } from '../src/client/NewsPage.tsx'
import { newsAddress } from '../src/client/address.ts'
import { en, zh } from '../src/client/locales.ts'

it.each([['en', en.draft], ['zh', zh.draft]])('keeps the %s creation draft governed by the plugin review preference', (_locale, draft) => {
  expect(draft).toMatchSnapshot()
})

const page: NewsSnapshot = {
  today: '2026-11-02', timeZone: 'Asia/Shanghai', settings: { revision: 0, sources: [], autoRefresh: false, intervalMinutes: 30 },
  sources: [], collecting: false, failure: null, lastAttemptAt: null, totalStored: 0, totalMatching: 0, rows: [],
  query: { day: 'published-today', sourceId: '', category: '', search: '', offset: 0, limit: 20 },
}

it.each([true, false])('keeps news usable with music service enabled=%s and opens only an editable draft', async (musicEnabled) => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(Resources).await()
  ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' } } } as never, () => null)
  const startSession = vi.fn<(_workspace: undefined, options: { prompt: string; whenDraftExists: string }) => void>()
  ctx.provide('uiWorkspace', { startSession } as never)
  const aborted = vi.fn()
  class RemoteStub extends Service {
    constructor(context: Context) { super(context, 'remote') }
    private mounts = 0
    $mount() {
      if (this.mounts++) return this.ctx.reflect.provide('remote.mediaMusic', {
        list: async () => { if (!musicEnabled) throw new Error('Host music service is disabled'); return { ok: true, value: { tracks: [], selection: { track: null, gainDb: -18, fadeSeconds: 1 }, maxBytes: 1000 } } },
        choose: async () => { if (!musicEnabled) throw new Error('Host music service is disabled'); return { ok: true, value: { track: null, gainDb: -18, fadeSeconds: 1 } } },
        importAudio: async () => ({ ok: true, value: {} }), preview: async () => ({ ok: true, value: 'data:audio/mp4;base64,AA==' }),
      })
      return this.ctx.reflect.provide('remote.news', {
        async *watch(_query: object, signal: AbortSignal) {
          try {
            yield page
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve()
              else signal.addEventListener('abort', () => { resolve() }, { once: true })
            })
          } finally { aborted() }
        },
        read: async () => { throw new Error('Connection closed') },
        prepare: async () => ({ ok: true, value: { materials: { images: [] } } }),
        image: async (id: string, url: string) => ({ ok: true, value: `${id}:${url}` }),
        refresh: async () => ({ ok: true, value: undefined }),
        save: async () => ({ ok: true, value: undefined }),
      })
    }
  }
  new RemoteStub(ctx)
  const fiber = ctx.plugin({ apply, inject: [...inject] }); await fiber.await()
  const source = ctx.resources.source(newsAddress(page.query))
  const release = source.subscribe(() => {})
  onTestFinished(release)
  await vi.waitFor(() => { expect(source.getSnapshot()).toMatchObject({ status: 'live', value: page }) })
  const detail = ctx.resources.source('dsh-resource://news-article/news-missing')
  const releaseDetail = detail.subscribe(() => {})
  onTestFinished(releaseDetail)
  await vi.waitFor(() => { expect(detail.getSnapshot()).toMatchObject({ status: 'failed' }) })
  const materials = ctx.resources.source('dsh-resource://news-materials/news-selected')
  const image = ctx.resources.source(`dsh-resource://news-image/news-selected?url=${encodeURIComponent('https://cdn.example.com/1.png?a=b')}`)
  onTestFinished(materials.subscribe(() => {}))
  onTestFinished(image.subscribe(() => {}))
  await vi.waitFor(() => { expect(materials.getSnapshot()).toMatchObject({ status: 'live', value: { materials: { images: [] } } }) })
  await vi.waitFor(() => { expect(image.getSnapshot()).toMatchObject({ status: 'live', value: 'news-selected:https://cdn.example.com/1.png?a=b' }) })
  const entry = ctx.slots.entries('main')[0]!
  const face: object | undefined = entry.inject?.(undefined as never)
  if (!face) throw new Error('News actions were not injected')
  const actions = face as NewsActions
  expect(await actions.collect()).toBeNull()
  expect(await actions.selectMusic(null, -18)).toBe(musicEnabled ? null : 'musicError')
  expect(await actions.importMusic(new File(['too large'], 'bgm.wav'), 1)).toBe('musicSize')
  const music = ctx.resources.source('dsh-resource://news-music/library')
  const releaseMusic = music.subscribe(() => {})
  onTestFinished(releaseMusic)
  await vi.waitFor(() =>{  expect(music.getSnapshot()).toMatchObject(musicEnabled ? { status: 'live', value: { selection: { track: null } } } : { status: 'failed' }) })
  const article: NewsArticleRow = { id: 'news-selected' as NewsArticleId, sourceId: 'feed-1' as NewsSourceId,
    sourceName: 'Source', title: 'Selected report', url: 'https://example.com/report', category: 'Technology', summary: 'Excerpt',
    publishedAt: null, firstCollectedAt: '2026-11-02T00:00:00Z', lastSeenAt: '2026-11-02T00:00:00Z', contentTruncated: false }
  await actions.create(article)
  expect(startSession).toHaveBeenCalledOnce()
  expect(startSession.mock.calls[0]?.[1].prompt).toContain(article.id)
  expect(startSession.mock.calls[0]?.[1].prompt).toMatch(/新闻资讯视频|factual news video/)
  expect(startSession.mock.calls[0]?.[1].prompt).toMatch(/30/)
  expect(startSession.mock.calls[0]?.[1].whenDraftExists).toBe('append')
  release(); releaseDetail()
  await fiber.dispose()
  await vi.waitFor(() => { expect(aborted).toHaveBeenCalledOnce() })
  expect(ctx.slots.entries('main')).toHaveLength(0)
  expect(ctx.resources.source(newsAddress(page.query)).getSnapshot().status).toBe('none')
})
