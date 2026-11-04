/** News navigation and resource providers; components receive data through framework hooks. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ResourceOpenContext } from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, remoteErrorOf, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { NewsArticle, NewsArticleId, NewsPreparedArticle, NewsSnapshot } from '@deepseek-ai/dsh-news-collector/client'
import musicRemote from '@deepseek-ai/dsh-media-postprocess/remote'
import type { MusicSnapshot } from '@deepseek-ai/dsh-media-postprocess/client'
import newsRemote from '@deepseek-ai/dsh-news-collector/remote'
import { NewsPage, NewsIcon, type NewsActions } from './NewsPage.tsx'
import { newsQuery } from './address.ts'
import { en, zh, type NewsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { 'news.page': NewsLocaleKey }
  interface ResourceProtocolMap { 'news-list': NewsSnapshot; 'news-article': NewsArticle; 'news-materials': NewsPreparedArticle; 'news-image': string; 'news-music': MusicSnapshot }
}
/** Page navigation, typed remote calls and resource subscriptions. */
export const inject = ['slots', 'locale', 'remote', 'resources', 'uiWorkspace']
/** Mount a news library page and its source/detail resources.
 * @param ctx Browser services scoped to this plugin.
 * @returns Resolution when the generated news namespace is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.effect(() => ctx.remote.$mount(newsRemote))
  await ctx.effect(() => ctx.remote.$mount(musicRemote))
  await ctx.inject(['remote', 'remote.news', 'remote.mediaMusic'], mountPage)
}

/** Build a provider that loads one article value per open and reports any failure as a news read failure. */
function readOnce<T>(load: (id: NewsArticleId, address: URL) => Promise<RemoteResult<T>>) {
  return async function* open(address: string, { signal }: ResourceOpenContext): AsyncGenerator<RemoteResult<T>> {
    const url = new URL(address)
    try {
      const result = await load(decodeURIComponent(url.pathname.slice(1)) as NewsArticleId, url)
      if (!signal.aborted) yield result
    } catch (error) {
      if (!signal.aborted) yield { ok: false as const,
        error: remoteErrorOf(error) ?? new RemoteError('news/operation-failed', 'News read failed', { reason: 'READ_FAILED' }) }
    }
  }
}

function mountPage(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('news.page', { en, zh, ja: en, es: en, fr: en, de: en, ru: en, pt: en }))
  const t = ctx.locale.bind('news.page')
  ctx.effect(() => ctx.resources.register<'news-list'>({ protocol: 'news-list',
    async *open(address, { signal }) {
      try { for await (const value of ctx.remote.news.watch(newsQuery(address), signal)) yield { ok: true as const, value } }
      catch (error) {
        if (!signal.aborted) {
          yield { ok: false as const, error: remoteErrorOf(error) ?? new RemoteError('news/operation-failed', 'News subscription failed', { reason: 'READ_FAILED' }) }
        }
      }
    },
  }))
  ctx.effect(() => ctx.resources.register<'news-article'>({ protocol: 'news-article', open: readOnce(id => ctx.remote.news.read(id)) }))
  ctx.effect(() => ctx.resources.register<'news-materials'>({ protocol: 'news-materials', open: readOnce(id => ctx.remote.news.prepare(id)) }))
  ctx.effect(() => ctx.resources.register<'news-image'>({ protocol: 'news-image',
    open: readOnce((id, address) => ctx.remote.news.image(id, address.searchParams.get('url') ?? '')) }))
  ctx.effect(() => ctx.resources.register<'news-music'>({ protocol: 'news-music', async *open(_address, { signal }) {
    try {
      const result = await ctx.remote.mediaMusic.list('news')
      if (!signal.aborted) yield result
    } catch (error) {
      if (!signal.aborted) yield { ok: false as const, error: remoteErrorOf(error) ?? new RemoteError('media-music/failed', 'Music library unavailable', { reason: 'READ_FAILED' }) }
    }
  } }))
  const actions: NewsActions = {
    importMusic: async (file, maxBytes) => {
      if (!file.size || file.size > maxBytes) return 'musicSize'
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768))
        const result = await ctx.remote.mediaMusic.importAudio(file.name, btoa(binary))
        return result.ok ? null : 'musicError'
      } catch (_error) { return 'musicError' /* The editor retains its library after an uncertain upload. */ }
    },
    selectMusic: async (id, gainDb) => {
      try { const result = await ctx.remote.mediaMusic.choose('news', id, gainDb); return result.ok ? null : 'musicError' }
      catch (_error) { return 'musicError' /* Retain the selected row until a refreshed read confirms persistence. */ }
    },
    previewMusic: async (id) => {
      try { const result = await ctx.remote.mediaMusic.preview(id); return result.ok ? result.value : null }
      catch (_error) { return null /* Preview failure is visible beside the retained track. */ }
    },
    collect: async () => {
      try { const result = await ctx.remote.news.refresh(); return result.ok ? null : 'operationError' }
      catch (_error) { return 'operationError' /* A lost reply is visible; the retained collection remains queryable. */ }
    },
    saveSources: async (settings) => {
      let result
      try { result = await ctx.remote.news.save(settings) }
      catch (_error) { return 'saveError' /* Keep the editor draft when transport outcome is unknown. */ }
      if (result.ok) return null
      if (result.error.code === 'news/operation-failed') {
        if (result.error.details.reason === 'SETTINGS_CHANGED') return 'changedError'
        if (result.error.details.reason === 'BUSY') return 'busyError'
      }
      return 'saveError'
    },
    create: (article) => {
      try {
        ctx.uiWorkspace.startSession(undefined, { prompt: t('draft', { id: article.id, title: article.title, url: article.url }), whenDraftExists: 'append' })
        return Promise.resolve(null)
      } catch (_error) { return Promise.resolve('createError') /* Keep the news page available when opening a draft fails. */ }
    },
  }
  const panel = 'news' as MainPanelId
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, locale: 'news.page', inject: () => actions }, NewsPage)))
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panel, order: 5, locale: 'news.page', label: () => t('title') }, NewsIcon)))
}
