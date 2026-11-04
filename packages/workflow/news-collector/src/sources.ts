/** Source-kind response decoding and post-author confirmation for JSON news sources. */
import { z } from 'zod'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { articleRecord, articleUrl, imageAddress, NewsError, parseFeed, plainText, publicationDate, type ArticleTextLimits, type ParsedSource } from './feed.ts'
import type { NewsArticleId, NewsSource } from './types.ts'

/** Collection budgets shared by every source decoder. */
export interface SourceLimits extends ArticleTextLimits {
  /** Days of recent posts requested from an XTracker source. */
  postLookbackDays: number
  /** Maximum unconfirmed post authors looked up per source per collection. */
  maxAuthorChecks: number
}
/** Per-source inputs that let the XTracker decoder confirm authorship. */
export interface AuthorChecks {
  /** Whether an earlier collection already confirmed and retained this article. */
  retained: (id: NewsArticleId) => boolean
  /** Post IDs an earlier collection rejected; the decoder adds rejections and drops IDs outside the response. */
  rejected: Set<string>
  /** Fetch one URL within the source deadline. */
  fetch: (url: string) => Promise<WebFetchResult>
  /** Source deadline and collector lifetime; once aborted, remaining posts wait for the next collection. */
  signal: AbortSignal
}

const X_OEMBED_URL = 'https://publish.x.com/oembed'
const POST_TITLE_CHARS = 80
const X_MEDIA_URL = /https:\/\/pbs\.twimg\.com\/media\/[^\s"'<>]+/gu
const XTRACKER_PATH = /^\/api\/users\/([A-Za-z0-9_]{1,15})\/posts\/?$/u
// Factba.se publishes these placeholders for posts without words of their own.
const FACTBASE_PLACEHOLDER = /^\[[A-Za-z ]+\]$/u
const FACTBASE_REPOST = /^RT\b/u

const rowsBody = z.object({ data: z.array(z.unknown()) })
const wallstreetcnBody = z.object({ data: z.object({ items: z.array(z.unknown()) }) })
const factbaseRow = z.object({
  date: z.string(), text: z.string().nullable(), image_url: z.string().nullable().optional(), post_url: z.string().min(1),
})
const xtrackerRow = z.object({ platformId: z.string().regex(/^\d{1,25}$/u), content: z.string(), createdAt: z.string() })
const wallstreetcnRow = z.object({
  title: z.string(), content: z.string().nullable().optional(), display_time: z.number().int().positive(), uri: z.string().min(1),
  image: z.object({ uri: z.string().optional() }).nullable().optional(), is_paid: z.boolean().optional(),
})
const oembedBody = z.object({ html: z.string() })

function decodeBody<T>(body: string, schema: z.ZodType<T>): T {
  let raw: unknown
  try { raw = JSON.parse(body) } catch (error) { throw new NewsError('INVALID_RESPONSE', 'Source did not return JSON', { cause: error }) }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new NewsError('INVALID_RESPONSE', 'Source response is missing expected fields', { cause: parsed.error })
  return parsed.data
}

/** Title a post by its first line; the caller supplies trimmed, nonempty text. */
function postTitle(text: string): string {
  const line = text.slice(0, `${text}\n`.indexOf('\n')).trim()
  return line.length > POST_TITLE_CHARS ? `${line.slice(0, POST_TITLE_CHARS)}…` : line
}

function rejectUnreadable(total: number, malformed: number): void {
  if (total > 0 && malformed === total) throw new NewsError('INVALID_RESPONSE', 'Source response contains no readable entries')
}

/** Read the X handle whose posts an XTracker source address lists.
 * @param url Source address.
 * @returns Handle, or undefined when the address is not an XTracker post listing.
 */
export function xtrackerHandle(url: string): string | undefined {
  return XTRACKER_PATH.exec(new URL(url).pathname)?.[1]
}

/** Resolve the address requested for one collection.
 * @param source Saved source definition.
 * @param now Collection time in UTC.
 * @param lookbackDays Recent post window applied to XTracker sources.
 * @returns The saved address, plus the XTracker start date when that kind needs one.
 */
export function sourceRequestUrl(source: NewsSource, now: string, lookbackDays: number): string {
  if (source.kind !== 'xtracker') return source.url
  const url = new URL(source.url)
  url.searchParams.set('startDate', new Date(Date.parse(now) - lookbackDays * 86_400_000).toISOString())
  return url.href
}

function parseFactbase(body: string, source: NewsSource, collectedAt: string, limits: SourceLimits): ParsedSource {
  const rows = decodeBody(body, rowsBody).data.slice(0, limits.maxItemsPerFeed)
  const parsed: ParsedSource = { articles: [], skipped: 0 }
  let malformed = 0
  for (const candidate of rows) {
    const row = factbaseRow.safeParse(candidate)
    if (!row.success) { malformed++; parsed.skipped++; continue }
    const text = plainText(row.data.text ?? '')
    const url = articleUrl(row.data.post_url, source.url)
    if (!url || !text || FACTBASE_PLACEHOLDER.test(text) || FACTBASE_REPOST.test(text)) { parsed.skipped++; continue }
    parsed.articles.push(articleRecord(source, collectedAt, limits, { title: postTitle(text), url, text,
      publishedAt: publicationDate(row.data.date), imageUrl: imageAddress(row.data.image_url, source.url) }))
  }
  rejectUnreadable(rows.length, malformed)
  return parsed
}

function parseWallstreetcn(body: string, source: NewsSource, collectedAt: string, limits: SourceLimits): ParsedSource {
  const rows = decodeBody(body, wallstreetcnBody).data.items.slice(0, limits.maxItemsPerFeed)
  const parsed: ParsedSource = { articles: [], skipped: 0 }
  let malformed = 0
  for (const candidate of rows) {
    const row = wallstreetcnRow.safeParse(candidate)
    if (!row.success) { malformed++; parsed.skipped++; continue }
    // Search highlighting wraps fragments of one word, so it is removed without leaving a gap.
    const title = plainText(row.data.title.replace(/<\/?em>/giu, ''))
    const address = articleUrl(row.data.uri, source.url)
    if (!address || !title || row.data.is_paid) { parsed.skipped++; continue }
    const url = new URL(address)
    url.search = ''
    parsed.articles.push(articleRecord(source, collectedAt, limits, { title, url: url.href,
      text: plainText((row.data.content ?? '').replace(/<\/?em>/giu, '')),
      publishedAt: new Date(row.data.display_time * 1000).toISOString(),
      imageUrl: imageAddress(row.data.image?.uri, source.url) }))
  }
  rejectUnreadable(rows.length, malformed)
  return parsed
}

/** Ask X which account wrote one post, because XTracker lists reposts under the tracked account.
 * @param postId Numeric X post identity.
 * @param fetch Request function bound to the source deadline.
 * @returns Handle of the true author, or null when X no longer serves the post.
 */
async function postAuthor(postId: string, fetch: AuthorChecks['fetch']): Promise<string | null> {
  const post = encodeURIComponent(`https://x.com/i/status/${postId}`)
  const result = await fetch(`${X_OEMBED_URL}?url=${post}&omit_script=1`)
  if (result.statusCode === 404) return null
  if (result.statusCode < 200 || result.statusCode >= 300) throw new NewsError('AUTHOR_CHECK_FAILED', 'X rejected the author lookup')
  const author = /&mdash;[^<]*\(@(\w+)\)/u.exec(decodeBody(result.body.content, oembedBody).html)?.[1]
  if (!author) throw new NewsError('AUTHOR_CHECK_FAILED', 'X response does not name the post author')
  return author
}

async function parseXTracker(
  body: string, source: NewsSource, collectedAt: string, limits: SourceLimits, checks: AuthorChecks,
): Promise<ParsedSource> {
  const handle = xtrackerHandle(source.url)
  if (!handle) throw new NewsError('INVALID_RESPONSE', 'Source address does not name an X account')
  const rows = decodeBody(body, rowsBody).data
  const readable = rows.flatMap((candidate) => { const row = xtrackerRow.safeParse(candidate); return row.success ? [row.data] : [] })
  rejectUnreadable(rows.length, rows.length - readable.length)
  const posts = readable.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limits.maxItemsPerFeed)
  const parsed: ParsedSource = { articles: [], skipped: rows.length - readable.length }
  let budget = limits.maxAuthorChecks
  let confirmed = false
  let failed = false
  for (const post of posts) {
    const imageUrl = post.content.match(X_MEDIA_URL)?.[0]
    const text = post.content.replace(X_MEDIA_URL, '').trim()
    if (!text) { parsed.skipped++; continue }
    const article = articleRecord(source, collectedAt, limits, { title: postTitle(text), text, imageUrl,
      url: `https://x.com/${handle}/status/${post.platformId}`, publishedAt: publicationDate(post.createdAt) })
    if (checks.retained(article.id)) { parsed.articles.push(article); continue }
    if (checks.rejected.has(post.platformId)) { parsed.skipped++; continue }
    if (budget === 0 || checks.signal.aborted) continue
    budget--
    let author: string | null
    try { author = await postAuthor(post.platformId, checks.fetch) } catch (_error) {
      failed = true
      continue // Unconfirmed posts stay out and are retried by the next collection.
    }
    if (author?.toLowerCase() === handle.toLowerCase()) {
      parsed.articles.push(article)
      confirmed = true
    } else {
      checks.rejected.add(post.platformId)
      parsed.skipped++
    }
  }
  const listed = new Set(posts.map(post => post.platformId))
  for (const id of checks.rejected) if (!listed.has(id)) checks.rejected.delete(id)
  if (failed && !confirmed) throw new NewsError('AUTHOR_CHECK_FAILED', 'No new post author could be confirmed')
  return parsed
}

/** Decode one complete source response with the decoder its kind selects.
 * @param body Complete response text; truncated responses must be rejected by the caller.
 * @param source Saved source definition.
 * @param collectedAt Collection time in UTC.
 * @param limits Per-source count, text and author-check budgets.
 * @param checks Author confirmation inputs used by XTracker sources.
 * @returns Source-attributed records and the count of entries that were left out.
 */
export async function parseSource(
  body: string, source: NewsSource, collectedAt: string, limits: SourceLimits, checks: AuthorChecks,
): Promise<ParsedSource> {
  switch (source.kind) {
    case 'feed': return await parseFeed(body, source, collectedAt, limits)
    case 'factbase': return parseFactbase(body, source, collectedAt, limits)
    case 'wallstreetcn': return parseWallstreetcn(body, source, collectedAt, limits)
    case 'xtracker': return await parseXTracker(body, source, collectedAt, limits, checks)
    default: return assertNever(source.kind, 'news source kind')
  }
}
