/** Validated non-session storage shared by news pages and tools. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { xtrackerHandle } from './sources.ts'
import type { NewsSourceId, NewsArticleId, NewsSource, NewsSettings, NewsArticle, NewsSourceStatus, NewsQuery, NewsArticleMaterials } from './types.ts'

/** Settings singleton key, independent of any conversation. */
export const settingsKey = brandString<Branded<'NewsSettingsKey'>>('settings')
/** Public HTTPS addresses without embedded credentials. */
export const newsUrlSchema = z.url().max(2048).refine((value) => {
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password
}, 'Use an HTTPS URL without credentials')
/** Source definitions received from configuration, remote editors and saved settings; records saved before `kind` existed are feeds. */
export const sourceSchema: z.ZodType<NewsSource> = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).transform(value => brandString<NewsSourceId>(value)),
  kind: z.enum(['feed', 'factbase', 'xtracker', 'wallstreetcn']).default('feed'),
  name: z.string().trim().min(1).max(80), url: newsUrlSchema,
  speaker: z.string().trim().min(1).max(40).optional(),
  category: z.string().trim().min(1).max(40), enabled: z.boolean(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'xtracker' && !xtrackerHandle(value.url)) ctx.addIssue({ code: 'custom', path: ['url'], message: 'Use an XTracker /api/users/<handle>/posts address' })
})
/** Settings reject duplicate identities and URLs before any write. */
export const settingsSchema: z.ZodType<NewsSettings> = z.object({
  revision: z.number().int().nonnegative(), sources: z.array(sourceSchema).max(20),
  autoRefresh: z.boolean(), intervalMinutes: z.number().int().min(5).max(1440),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.sources.map(source => source.id)).size !== value.sources.length
    || new Set(value.sources.map(source => new URL(source.url).href)).size !== value.sources.length) {
    ctx.addIssue({ code: 'custom', message: 'Source IDs and URLs must be unique' })
  }
})
const date = z.iso.datetime()
const articleSchema: z.ZodType<NewsArticle> = z.object({
  id: z.string().regex(/^news-[a-f0-9]{32}$/).transform(value => brandString<NewsArticleId>(value)),
  sourceId: z.string().transform(value => brandString<NewsSourceId>(value)),
  sourceName: z.string(), category: z.string(), title: z.string(), url: newsUrlSchema,
  summary: z.string(), content: z.string(), imageUrl: newsUrlSchema.optional(), speaker: z.string().optional(),
  publishedAt: date.nullable(),
  firstCollectedAt: date, lastSeenAt: date, contentTruncated: z.boolean(),
}).strict()
const statusSchema: z.ZodType<NewsSourceStatus> = z.object({
  id: z.string().transform(value => brandString<NewsSourceId>(value)), attemptedAt: date, lastSuccessAt: date.nullable(),
  state: z.enum(['succeeded', 'failed']), added: z.number().int().nonnegative(), seen: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(), errorCode: z.string().nullable(),
}).strict()
const materialsSchema: z.ZodType<NewsArticleMaterials> = z.object({
  articleId: z.string().regex(/^news-[a-f0-9]{32}$/).transform(value => brandString<NewsArticleId>(value)),
  sourceUrl: newsUrlSchema, fetchedAt: date, content: z.string(),
  images: z.array(z.object({
    url: newsUrlSchema, sourceUrl: newsUrlSchema, title: z.string(), alt: z.string(), line: z.number().int().nonnegative().default(0),
  }).strict()),
  warnings: z.array(z.enum(['NO_IMAGES', 'CONTENT_TRUNCATED', 'IMAGES_TRUNCATED', 'RETAINED_POST'])),
}).strict()
/** Complete list requests are validated at tool and remote entry points. */
export const querySchema: z.ZodType<NewsQuery> = z.object({
  day: z.enum(['published-today', 'collected-today', 'all']), sourceId: z.string().max(80),
  category: z.string().max(40), search: z.string().max(200),
  offset: z.number().int().min(0).max(100000), limit: z.number().int().min(1).max(50),
}).strict()
/** Article bodies use independent records; unrelated sessions never own this library. */
export const newsDomain = defineDomain({
  name: 'news_collector', version: 4, compatibleVersions: [1, 2, 3], layout: 'per-record',
  tables: {
    settings: domainTable<typeof settingsKey, NewsSettings>(settingsSchema),
    articles: domainTable<NewsArticleId, NewsArticle>(articleSchema),
    statuses: domainTable<NewsSourceId, NewsSourceStatus>(statusSchema),
    materials: domainTable<NewsArticleId, NewsArticleMaterials>(materialsSchema),
  },
})
