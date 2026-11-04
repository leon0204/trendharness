/** RSS/Atom parsing and the shared construction of plain-text articles with canonical identities. */
import { createHash } from 'node:crypto'
import Parser from 'rss-parser'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { NewsArticle, NewsArticleId, NewsSource } from './types.ts'

const itemSchema = z.object({
  title: z.string().optional(), link: z.string().optional(),
  sourcePublished: z.string().optional(), sourcePubDate: z.string().optional(), sourceDate: z.string().optional(),
  contentSnippet: z.string().optional(), content: z.string().optional(), summary: z.string().optional(),
  contentEncoded: z.string().optional(),
  mediaContent: z.array(z.unknown()).optional(), mediaThumbnail: z.array(z.unknown()).optional(),
  enclosure: z.object({ url: z.string().optional(), type: z.string().optional() }).optional(),
})
const mediaSchema = z.object({ $: z.object({
  url: z.string(), type: z.string().optional(), medium: z.string().optional(), width: z.coerce.number().optional(),
}) })
/** Safe collection errors; source markup and raw transport errors never become UI copy. */
export class NewsError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) { super(message, options); this.name = 'NewsError' }
}
/** Normalize public article URLs without changing content-defining query parameters.
 * @param value Feed-provided URL.
 * @param base Feed address used for relative links.
 * @returns Canonical HTTPS URL or undefined when unusable.
 */
export function articleUrl(value: string, base: string): string | undefined {
  let url: URL
  try { url = new URL(value, base) } catch (_error) { return undefined /* Malformed feed entries are counted and skipped. */ }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key) || key === 'fbclid' || key === 'gclid') url.searchParams.delete(key)
  return url.href
}
/** Normalize an optional source-provided image address.
 * @param value Source-provided address, possibly absent.
 * @param base Source address used for relative links.
 * @returns Canonical HTTPS URL, or undefined when absent or unusable.
 */
export function imageAddress(value: string | null | undefined, base: string): string | undefined {
  return value ? articleUrl(value, base) : undefined
}
/** Convert only zoned source dates; a collection clock never replaces a missing date.
 * @param value Original publication timestamp.
 * @returns UTC timestamp, or null for missing/ambiguous/invalid dates.
 */
export function publicationDate(value: string | undefined): string | null {
  if (!value || !/(?:Z|[+-]\d\d:?\d\d|GMT|UTC)\s*$/i.test(value)) return null
  const millis = Date.parse(value)
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null
}
/** Reduce source markup to plain text.
 * @param value Source text that can contain HTML.
 * @returns Text without scripts, styles, tags or repeated spaces.
 */
export function plainText(value: string): string {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').trim()
}
/** Per-source entry and per-article text budgets. */
export interface ArticleTextLimits {
  /** Maximum entries examined per source per collection. */
  maxItemsPerFeed: number
  /** Maximum retained text characters per article. */
  maxContentChars: number
}
/** Source-independent fields of one decoded entry. */
export interface ArticleFields {
  /** Display title. */
  title: string
  /** Canonical HTTPS address, which determines record identity. */
  url: string
  /** Plain source text. */
  text: string
  /** Zoned publication time in UTC, or null when unknown. */
  publishedAt: string | null
  /** Source-provided HTTPS image. */
  imageUrl: string | undefined
}
/** Decoded records and the count of entries left out of them. */
export interface ParsedSource {
  /** Source-attributed records. */
  articles: NewsArticle[]
  /** Entries left out because they were malformed, unusable or rejected. */
  skipped: number
}
/** Build one retained article and apply the text budget.
 * @param source Saved source definition.
 * @param collectedAt Collection time in UTC.
 * @param limits Text budget.
 * @param fields Decoded entry.
 * @returns Record attributed to the source, including its speaker when it publishes that person's posts.
 */
export function articleRecord(source: NewsSource, collectedAt: string, limits: ArticleTextLimits, fields: ArticleFields): NewsArticle {
  const content = fields.text.slice(0, limits.maxContentChars)
  return { id: brandString<NewsArticleId>(`news-${createHash('sha256').update(fields.url).digest('hex').slice(0, 32)}`),
    sourceId: source.id, sourceName: source.name, category: source.category, title: fields.title.slice(0, 300), url: fields.url,
    summary: content.slice(0, 180), content, contentTruncated: fields.text.length > content.length,
    ...(fields.imageUrl ? { imageUrl: fields.imageUrl } : {}), ...(source.speaker ? { speaker: source.speaker } : {}),
    publishedAt: fields.publishedAt, firstCollectedAt: collectedAt, lastSeenAt: collectedAt }
}
function feedImage(item: z.infer<typeof itemSchema>): string | undefined {
  // Feeds can list one image at several sizes; the widest suits every display.
  const media = [...item.mediaContent ?? [], ...item.mediaThumbnail ?? []].flatMap((candidate) => {
    const parsed = mediaSchema.safeParse(candidate)
    return parsed.success && !/^(?:video|audio)/iu.test(parsed.data.$.type ?? parsed.data.$.medium ?? '') ? [parsed.data.$] : []
  }).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url
  const enclosure = /^image\//iu.test(item.enclosure?.type ?? '') ? item.enclosure?.url : undefined
  return media ?? enclosure ?? /<img\b[^>]*\bsrc=["']([^"']+)/iu.exec(`${item.contentEncoded ?? ''}${item.content ?? ''}`)?.[1]
}
/** Decode one bounded feed into source-attributed plain-text records.
 * @param xml Complete RSS/Atom response; truncated responses must be rejected by the caller.
 * @param source Saved source definition.
 * @param collectedAt Collection time in UTC.
 * @param limits Per-feed count and per-article text budgets.
 * @returns Parsed records and count of malformed entries, excluding entries beyond the configured limit.
 */
export async function parseFeed(xml: string, source: NewsSource, collectedAt: string, limits: ArticleTextLimits): Promise<ParsedSource> {
  // A feed is data; document type/entity declarations are unnecessary for supported RSS/Atom.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new NewsError('INVALID_FEED', 'Feed declarations are not supported')
  let raw: unknown
  // Preserve source dates: rss-parser normalizes Atom updated into pubDate, which is not a publication date.
  const parser = new Parser({ customFields: { item: [['published', 'sourcePublished'], ['pubDate', 'sourcePubDate'], ['dc:date', 'sourceDate'],
    ['content:encoded', 'contentEncoded'], ['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumbnail', { keepArray: true }]] } })
  try { raw = await parser.parseString(xml) } catch (error) { throw new NewsError('INVALID_FEED', 'Source did not return a readable RSS or Atom feed', { cause: error }) }
  const parsed = z.object({ items: z.array(z.unknown()) }).safeParse(raw)
  if (!parsed.success) throw new NewsError('INVALID_FEED', 'Source did not return feed entries')
  const articles: NewsArticle[] = []
  let skipped = 0
  for (const candidate of parsed.data.items.slice(0, limits.maxItemsPerFeed)) {
    const item = itemSchema.safeParse(candidate)
    if (!item.success || !item.data.title?.trim() || !item.data.link) { skipped++; continue }
    const url = articleUrl(item.data.link, source.url)
    if (!url) { skipped++; continue }
    // rss-parser supplies contentSnippet as text; strip residual markup from fallback summaries.
    articles.push(articleRecord(source, collectedAt, limits, { title: item.data.title.trim(), url,
      text: plainText(item.data.contentSnippet ?? item.data.summary ?? item.data.content ?? ''),
      publishedAt: publicationDate(item.data.sourcePublished ?? item.data.sourcePubDate ?? item.data.sourceDate),
      imageUrl: imageAddress(feedImage(item.data), source.url) }))
  }
  if (parsed.data.items.length && !articles.length) throw new NewsError('INVALID_ITEMS', 'Feed contained no usable article links')
  return { articles, skipped }
}
