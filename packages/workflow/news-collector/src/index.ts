/** News collection service shared by the browser, schedule and logged model tools. */
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-tools'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { hostNetwork, NewsImageStore } from './article-images.ts'
import { NewsRuntime, type NewsLimits } from './runtime.ts'
import { NewsError } from './feed.ts'
import { newsDomain, settingsSchema, querySchema } from './storage.ts'
import { installNewsTools } from './tools.ts'
import type { NewsArticle, NewsArticleId, NewsPreparedArticle, NewsQuery, NewsSettings, NewsSnapshot, NewsSource } from './types.ts'
export type * from './types.ts'
export { newsDomain } from './storage.ts'

/** Deployment-owned collection budgets and first-run defaults; saved browser settings take precedence. */
export interface Config extends NewsLimits {
  /** First-run source definitions; saved browser settings take precedence. */
  sources: (Omit<NewsSource, 'id' | 'speaker'> & {
    /** Stable source identity, unique within the source list. */
    id: string
    /** Person whose own posts this source publishes; absent for reporting sources. */
    speaker?: string
  })[]
  /** Enable interval collection on first run. */
  autoRefresh: boolean
  /** Initial collection interval in minutes. */
  intervalMinutes: number
  /** Maximum idle interval before refreshing subscribed date filters. */
  watchIntervalSeconds: number
  /** Explicit harness home for saved images; omitted follows `DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
}
declare module '@deepseek-ai/cordis' {
  interface Context { /** Shared, durable news library. */ news: NewsCollector }
  interface Events {
    /** News records or collection state changed.
     * @mode emit
     */
    'news/changed'(): void
  }
}
/** One mounted news library; collection does not invoke a language or video model. */
export class NewsCollector extends TypertRemoteService {
  static inject = ['storageDomain', 'web', 'tools']
  static Config: z<Config> = z.object({
    sources: z.array(z.object({
      id: z.string().required(),
      kind: z.union(['feed', 'factbase', 'xtracker', 'wallstreetcn'] as const).required(),
      name: z.string().required(), url: z.string().required(), speaker: z.string(),
      category: z.string().required(), enabled: z.boolean().required(),
    })).max(20).required(),
    autoRefresh: z.boolean().required(), intervalMinutes: z.number().step(1).min(5).max(1440).required(),
    timeZone: z.string().required(), maxArticles: z.number().step(1).min(100).max(10000).required(),
    maxItemsPerFeed: z.number().step(1).min(1).max(200).required(), maxContentChars: z.number().step(1).min(100).max(20000).required(),
    fetchTimeoutMs: z.number().step(1).min(1000).max(60000).required(), maxFeedBytes: z.number().step(1).min(1024).max(10000000).required(),
    watchIntervalSeconds: z.number().step(1).min(5).max(300).required(),
    postLookbackDays: z.number().step(1).min(1).max(30).required(), maxAuthorChecks: z.number().step(1).min(1).max(100).required(),
    materialsCacheMinutes: z.number().step(1).min(1).max(1440).default(60),
    maxArticleImages: z.number().step(1).min(1).max(100).default(48),
    maxImageBytes: z.number().step(1).min(1024).max(20971520).default(10485760),
    maxArchivedArticles: z.number().step(1).min(0).max(500).default(30),
    dshHome: z.string(),
  })
  private readonly ready: Promise<NewsRuntime>
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'news')
    new Intl.DateTimeFormat('en-CA', { timeZone: config.timeZone }).format()
    const settings = settingsSchema.parse({
      revision: 0, sources: config.sources, autoRefresh: config.autoRefresh, intervalMinutes: config.intervalMinutes,
    })
    this.ready = ctx.storageDomain.open(newsDomain).then(async (domain) => {
      const images = new NewsImageStore(join(resolveDshHome(config.dshHome), 'news-images'), hostNetwork, config.maxImageBytes)
      const runtime = new NewsRuntime(domain, (url, signal) => ctx.web.fetch({ url }, signal), images, config, () => { ctx.emit('news/changed') })
      try { await runtime.initialize(settings) } catch (error) { await runtime.dispose(); throw error }
      return runtime
    })
    ctx.effect(async () => { const runtime = await this.ready; return () => runtime.dispose() })
    installNewsTools(ctx, this)
  }
  /** Query retained news and source health without collecting again.
   * @param query Date, source, category, text and paging filters.
   * @returns One bounded page, including source and last-success information.
   */
  @Remote
  async list(query: NewsQuery): Promise<NewsSnapshot> {
    return (await this.ready).snapshot(querySchema.parse(query))
  }
  /** Read the source-provided text saved for an article.
   * @param id Article identity returned by list.
   * @returns Retained content, which can be a feed excerpt rather than a complete report.
   */
  @Remote
  async read(id: NewsArticleId): Promise<NewsArticle> {
    return this.report(async () => (await this.ready).read(id))
  }
  /** Prepare original article text and images before opening a creation draft.
   * @param id Article identity returned by list.
   * @returns Cached materials with source dates, retrieval time and coverage warnings; concurrent callers share one fetch.
   */
  @Remote
  async prepare(id: NewsArticleId): Promise<NewsPreparedArticle> {
    return this.report(async () => (await this.ready).prepare(id))
  }
  /** Read one image of an article from its local copy, saving it first when needed.
   * @param id Article identity returned by list.
   * @param url Image address listed in the article's prepared materials; other addresses are refused.
   * @returns Data URL for an image element.
   */
  @Remote
  async image(id: NewsArticleId, url: string): Promise<string> {
    return this.report(async () => (await this.ready).image(id, url))
  }
  /** Start or join collection; disconnecting a caller does not cancel shared collection.
   * @returns Resolution when all enabled sources have settled; per-source failures are in list results.
   */
  @Remote
  async refresh(): Promise<void> { await this.report(async () => (await this.ready).refresh()) }
  /** Save source and scheduling edits with optimistic revision checking.
   * @param settings Complete replacement using the originally loaded revision.
   * @returns Resolution after durable save; rejected edits preserve the previous settings.
   */
  @Remote
  async save(settings: NewsSettings): Promise<void> {
    await this.report(async () => (await this.ready).save(settingsSchema.parse(settings)))
  }
  /** Stream retained pages with coalesced invalidations and bounded idle refreshes.
   * @param query Same page selection as list.
   * @param signal Cancels this subscriber only.
   * @returns Current page first, then changes; listeners and timers are released on cancellation.
   */
  @Remote({ mode: 'stream' })
  async *watch(query: NewsQuery, signal: AbortSignal): AsyncIterable<NewsSnapshot> {
    const selection = querySchema.parse(query)
    let dirty = true
    let wake: (() => void) | undefined
    const notify = () => { dirty = true; wake?.() }
    const dispose = this.ctx.on('news/changed', notify)
    signal.addEventListener('abort', notify)
    const timer = setInterval(notify, this.config.watchIntervalSeconds * 1000)
    const aborted = () => signal.aborted
    try {
      while (!aborted()) {
        if (!dirty) await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
        if (aborted()) break
        dirty = false
        yield await this.list(selection)
      }
    } finally { clearInterval(timer); dispose(); signal.removeEventListener('abort', notify) }
  }
  private async report<T>(run: () => Promise<T>): Promise<T> {
    try { return await run() } catch (error) {
      if (error instanceof NewsError) throw new RemoteError('news/operation-failed', error.message, { reason: error.code })
      throw error
    }
  }
}
export default NewsCollector
