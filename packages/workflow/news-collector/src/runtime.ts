/** Collection, retained settings and date-filtered queries with one mutation owner. */
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { NewsError } from './feed.ts'
import type { NewsImageStore } from './article-images.ts'
import { extractArticleMaterials } from './article-materials.ts'
import { parseSource, sourceRequestUrl, type SourceLimits } from './sources.ts'
import { newsDomain, settingsKey } from './storage.ts'
import type { NewsArticle, NewsArticleId, NewsArticleImage, NewsArticleMaterials, NewsPreparedArticle, NewsQuery, NewsSettings, NewsSnapshot, NewsSourceId, NewsSourceStatus } from './types.ts'

/** Deployment budgets independent of user-editable source settings. */
export interface NewsLimits extends SourceLimits {
  /** IANA timezone for calendar-day filters. */
  timeZone: string
  /** Maximum retained articles, pruned by last seen time. */
  maxArticles: number
  /** Per-source deadline for its requests, author lookups and parsing, in milliseconds. */
  fetchTimeoutMs: number
  /** Maximum accepted complete response size in bytes. */
  maxFeedBytes: number
  /** Freshness window for prepared detail text and image addresses. */
  materialsCacheMinutes: number
  /** Maximum original article images retained in one preparation. */
  maxArticleImages: number
  /** Largest saved image file in bytes. */
  maxImageBytes: number
  /** Articles saved after each collection, newest first; the rest wait for later passes. 0 saves images only when opened. */
  maxArchivedArticles: number
}
/** Render a UTC timestamp as a calendar date in the configured timezone.
 * @param value Zoned timestamp.
 * @param timeZone IANA zone validated during plugin loading.
 * @returns ISO calendar date for filtering and display.
 */
export function localDay(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
}
/** Owns all collection writes and drains them before closing its storage handle. */
export class NewsRuntime {
  private readonly lifetime = new AbortController()
  private work: Promise<void> | undefined
  private archiving: Promise<void> | undefined
  private readonly unarchivable = new Set<NewsArticleId>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private collecting = false
  private failure: string | null = null
  private readonly rejectedPosts = new Map<NewsSourceId, Set<string>>()
  private readonly preparations = new Map<NewsArticleId, Promise<NewsArticleMaterials>>()
  private readonly clock: () => string
  constructor(
    private readonly domain: Domain<typeof newsDomain>,
    private readonly fetch: (url: string, signal: AbortSignal) => Promise<WebFetchResult>,
    private readonly images: NewsImageStore,
    private readonly limits: NewsLimits,
    private readonly changed: () => void,
    clock: () => string = () => new Date().toISOString(),
  ) { this.clock = clock }

  /** Persist first-run defaults and arm scheduled collection.
   * @param defaults Deployment settings used only before the first saved settings record.
   * @returns Resolution after initialization is durable.
   */
  async initialize(defaults: NewsSettings): Promise<void> {
    if (!this.domain.table('settings').get(settingsKey)) await this.domain.table('settings').put(settingsKey, defaults)
    this.schedule()
  }
  /** Read durable settings.
   * @returns Current settings; callers must not mutate retained records.
   */
  settings(): NewsSettings {
    this.lifetime.signal.throwIfAborted()
    const settings = this.domain.table('settings').get(settingsKey)
    if (!settings) throw new NewsError('NOT_READY', 'News settings are not initialized')
    return settings
  }
  /** Atomically replace settings if no collection or newer editor superseded them.
   * @param request Complete settings carrying the revision originally loaded by the editor.
   * @returns Resolution after save; failure preserves the previous settings and caller draft.
   */
  async save(request: NewsSettings): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    if (this.work) throw new NewsError('BUSY', 'Collection or settings save is in progress')
    const pending = (async () => {
      if (request.revision !== this.settings().revision) throw new NewsError('SETTINGS_CHANGED', 'Reload settings before saving')
      await this.domain.table('settings').put(settingsKey, { ...request, revision: request.revision + 1 })
      this.changed()
    })()
    this.work = pending
    try { await pending } catch (error) {
      if (!(error instanceof NewsError) && !this.lifetime.signal.aborted) { this.failure = 'STORAGE_FAILED'; this.changed() }
      throw error
    } finally { this.work = undefined; this.schedule() }
  }
  /** Read one retained article without network calls.
   * @param id Identity returned by a list or collection.
   * @returns Source-provided text; it may be an excerpt and is not independent verification.
   */
  read(id: NewsArticleId): NewsArticle {
    this.lifetime.signal.throwIfAborted()
    const article = this.domain.table('articles').get(id)
    if (!article) throw new NewsError('NOT_FOUND', 'Article is no longer retained; refresh the list')
    return article
  }
  /** Prepare detail text and original image addresses once for browser and model consumers.
   * @param id Retained article identity.
   * @returns Cached or newly fetched materials; a failed refresh keeps serving the last successful extraction.
   */
  async prepare(id: NewsArticleId): Promise<NewsPreparedArticle> {
    const article = this.read(id)
    const cached = this.domain.table('materials').get(id)
    const age = cached ? Date.parse(this.clock()) - Date.parse(cached.fetchedAt) : Infinity
    if (cached && age >= 0 && age < this.limits.materialsCacheMinutes * 60_000) return { article, materials: cached }
    let pending = this.preparations.get(id)
    if (!pending) {
      pending = this.prepareArticle(article)
      this.preparations.set(id, pending)
      void pending.then(() => this.preparations.delete(id), () => this.preparations.delete(id))
    }
    try { return { article, materials: await pending } } catch (error) {
      if (cached && error instanceof NewsError) return { article, materials: cached }
      throw error
    }
  }
  /** Read one image of an article from its local copy, saving it first when needed.
   * @param id Retained article identity.
   * @param url Address listed in the article's materials; any other address is refused without network or file access.
   * @returns Data URL for an image element.
   */
  async image(id: NewsArticleId, url: string): Promise<string> {
    const article = this.read(id)
    const materials = this.domain.table('materials').get(id) ?? (await this.prepare(id)).materials
    const image = materials.images.find(item => item.url === url)
    if (!image) throw new NewsError('NOT_FOUND', 'Image is not part of this article')
    await this.saveImage(article.id, image)
    return this.images.read(article.id, image.url)
  }
  private async saveImage(id: NewsArticleId, image: NewsArticleImage): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.limits.fetchTimeoutMs)])
    await this.images.save(id, image.url, image.sourceUrl, signal)
    // Collection may prune an article while its image downloads.
    if (!this.domain.table('articles').get(id)) {
      await this.images.remove([id])
      throw new NewsError('NOT_FOUND', 'Article is no longer retained; refresh the list')
    }
  }
  /** Save every image of one article, attempting each before reporting the last failure. */
  private async archiveArticle(id: NewsArticleId): Promise<void> {
    const { materials } = await this.prepare(id)
    let failure: NewsError | undefined
    for (const image of materials.images) {
      try { await this.saveImage(id, image) } catch (error) {
        if (!(error instanceof NewsError)) throw error
        failure = error
      }
    }
    if (failure) throw failure
  }
  /** Save images of incomplete articles, newest first. An article that fails waits for a restart or for someone to open it. */
  private async archive(): Promise<void> {
    const articles = [...this.domain.table('articles').entries()].map(([, item]) => item)
      .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || b.firstCollectedAt.localeCompare(a.firstCollectedAt))
    let budget = this.limits.maxArchivedArticles
    for (const article of articles) {
      if (budget === 0) return
      if (this.unarchivable.has(article.id)) continue
      const cached = this.domain.table('materials').get(article.id)
      if (cached && !(await this.images.missing(article.id, cached.images.map(image => image.url))).length) continue
      budget--
      try { await this.archiveArticle(article.id) } catch (error) {
        this.lifetime.signal.throwIfAborted()
        if (!(error instanceof NewsError)) throw error
        this.unarchivable.add(article.id)
      }
    }
  }
  private startArchive(): void {
    if (this.archiving || this.failure) return
    this.archiving = this.archive().catch((_error: unknown) => {
      // Article failures stay inside the pass, so what arrives here is local storage failing or this runtime stopping.
      if (this.lifetime.signal.aborted) return
      this.failure = 'STORAGE_FAILED'
      if (this.timer) clearTimeout(this.timer)
      this.changed()
    }).finally(() => { this.archiving = undefined })
  }
  private async prepareArticle(article: NewsArticle): Promise<NewsArticleMaterials> {
    const source = this.settings().sources.find(item => item.id === article.sourceId)
    let materials: NewsArticleMaterials
    if (source?.kind === 'factbase' || source?.kind === 'xtracker') {
      materials = { articleId: article.id, sourceUrl: article.url, fetchedAt: this.clock(), content: article.content,
        images: article.imageUrl
          ? [{ url: article.imageUrl, sourceUrl: article.url, title: article.title, alt: article.title, line: 0 }]
          : [],
        warnings: ['RETAINED_POST', ...(!article.imageUrl ? ['NO_IMAGES' as const] : []), ...(article.contentTruncated ? ['CONTENT_TRUNCATED' as const] : [])] }
    } else {
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.limits.fetchTimeoutMs)])
      let result: WebFetchResult
      try { result = await this.fetch(article.url, signal) } catch (error) {
        this.lifetime.signal.throwIfAborted()
        throw new NewsError(signal.aborted ? 'ARTICLE_TIMEOUT' : 'ARTICLE_FETCH_FAILED', 'Article preparation failed; retry from the news page', { cause: error })
      }
      signal.throwIfAborted()
      if (result.statusCode < 200 || result.statusCode >= 300) throw new NewsError('HTTP_ERROR', 'Article server rejected the request')
      if (result.truncated || Buffer.byteLength(result.body.content) > this.limits.maxFeedBytes) throw new NewsError('ARTICLE_TOO_LARGE', 'Article response exceeded the configured limit')
      materials = extractArticleMaterials(result, article, this.clock(), this.limits)
    }
    this.lifetime.signal.throwIfAborted()
    // Collection may prune an article while its detail request is in flight.
    this.read(article.id)
    await this.domain.table('materials').put(article.id, materials)
    return materials
  }
  /** Query a stable page and visible collector health.
   * @param query Validated filters and paging.
   * @returns Matching records sorted by source publication time, with unknown dates last.
   */
  snapshot(query: NewsQuery): NewsSnapshot {
    const settings = this.settings()
    const today = localDay(this.clock(), this.limits.timeZone)
    const all = [...this.domain.table('articles').entries()].map(([, item]) => item)
    const search = query.search.trim().toLocaleLowerCase()
    const matching = all.filter((item) => {
      const stamp = query.day === 'published-today' ? item.publishedAt : item.firstCollectedAt
      return (query.day === 'all' || stamp !== null && localDay(stamp, this.limits.timeZone) === today)
        && (!query.sourceId || item.sourceId === query.sourceId) && (!query.category || item.category === query.category)
        && (!search || `${item.title}\n${item.summary}`.toLocaleLowerCase().includes(search))
    }).sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || b.firstCollectedAt.localeCompare(a.firstCollectedAt) || a.id.localeCompare(b.id))
    const sources = settings.sources.flatMap((source) => { const status = this.domain.table('statuses').get(source.id); return status ? [status] : [] })
    return { today, timeZone: this.limits.timeZone, settings, sources, collecting: this.collecting, failure: this.failure,
      lastAttemptAt: sources.map(source => source.attemptedAt).sort().at(-1) ?? null,
      totalStored: all.length, totalMatching: matching.length, query,
      rows: matching.slice(query.offset, query.offset + query.limit).map(({ content: _content, ...row }) => row) }
  }
  /** Collect each enabled source once; repeat requests join the current collection.
   * @returns Resolution after source statuses and article writes settle. Source failures stay visible individually.
   */
  refresh(): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    if (this.work) {
      if (this.collecting) return this.work
      return Promise.reject(new NewsError('BUSY', 'Settings save is in progress'))
    }
    const settings = this.settings()
    this.collecting = true
    this.failure = null
    if (this.timer) clearTimeout(this.timer)
    this.changed()
    const pending = Promise.resolve().then(async () => {
      for (const source of settings.sources.filter(item => item.enabled)) {
        this.lifetime.signal.throwIfAborted()
        const attemptedAt = this.clock()
        const previous = this.domain.table('statuses').get(source.id)
        let parsed: Awaited<ReturnType<typeof parseSource>>
        try {
          const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.limits.fetchTimeoutMs)])
          const result = await this.fetch(sourceRequestUrl(source, attemptedAt, this.limits.postLookbackDays), signal)
          signal.throwIfAborted()
          if (result.statusCode < 200 || result.statusCode >= 300) throw new NewsError('HTTP_ERROR', 'Source server rejected the request')
          if (result.truncated || Buffer.byteLength(result.body.content) > this.limits.maxFeedBytes) throw new NewsError('FEED_TOO_LARGE', 'Source response exceeded the configured limit')
          let rejected = this.rejectedPosts.get(source.id)
          if (!rejected) { rejected = new Set(); this.rejectedPosts.set(source.id, rejected) }
          parsed = await parseSource(result.body.content, source, attemptedAt, this.limits, { rejected, signal,
            retained: id => this.domain.table('articles').get(id) !== undefined,
            fetch: url => this.fetch(url, signal) })
          this.lifetime.signal.throwIfAborted()
        } catch (error) {
          this.lifetime.signal.throwIfAborted()
          const status: NewsSourceStatus = { id: source.id, attemptedAt, lastSuccessAt: previous?.lastSuccessAt ?? null,
            state: 'failed', added: 0, seen: 0, skipped: 0,
            errorCode: error instanceof NewsError ? error.code : 'FETCH_FAILED' }
          await this.domain.table('statuses').put(source.id, status)
          this.changed()
          continue
        }
        let added = 0
        for (const article of parsed.articles) {
          this.lifetime.signal.throwIfAborted()
          const existing = this.domain.table('articles').get(article.id)
          await this.domain.table('articles').put(article.id, { ...article,
            firstCollectedAt: existing?.firstCollectedAt ?? article.firstCollectedAt })
          if (!existing) added++
        }
        await this.domain.table('statuses').put(source.id, { id: source.id, attemptedAt, lastSuccessAt: attemptedAt,
          state: 'succeeded', added, seen: parsed.articles.length, skipped: parsed.skipped, errorCode: null })
        await this.prune()
        this.changed()
      }
    }).catch((error: unknown) => {
      if (!this.lifetime.signal.aborted) this.failure = 'STORAGE_FAILED'
      throw error
    }).finally(() => {
      this.collecting = false
      this.work = undefined
      if (!this.lifetime.signal.aborted) { this.changed(); this.schedule(); this.startArchive() }
    })
    this.work = pending
    return pending
  }
  /** Stop future ticks, cancel fetches and drain writes before closing storage.
   * @returns Resolution after all owned work and storage are closed.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('News collector stopped'))
    if (this.timer) clearTimeout(this.timer)
    const owned = [this.work, this.archiving].filter(item => item !== undefined)
    await Promise.allSettled([...owned, ...this.preparations.values()])
    await this.images.drain()
    await this.domain.close()
  }
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.lifetime.signal.aborted || this.failure) return
    const settings = this.settings()
    if (settings.autoRefresh) this.timer = setTimeout(() => {
      // refresh owns the persistent failure state; timed work has no awaiting caller.
      void this.refresh().catch((_error: unknown) => {})
    }, settings.intervalMinutes * 60_000)
  }
  private async prune(): Promise<void> {
    const records = [...this.domain.table('articles').entries()].sort(([, a], [, b]) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id))
    const expired = records.slice(this.limits.maxArticles).map(([id]) => id)
    if (expired.length) await this.domain.table('articles').deleteMany(expired)
    if (expired.length) await this.domain.table('materials').deleteMany(expired)
    await this.images.remove(expired)
  }
}
