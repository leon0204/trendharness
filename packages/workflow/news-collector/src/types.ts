/** Browser-safe news records and collection controls. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable identity of a configured source. */
export type NewsSourceId = Branded<'NewsSourceId'>
/** Canonical article URL hash. */
export type NewsArticleId = Branded<'NewsArticleId'>
/** Response decoder selected for one source. */
export type NewsSourceKind = 'feed' | 'factbase' | 'xtracker' | 'wallstreetcn'
/** One operator-configured news source. */
export interface NewsSource {
  /** Stable configured source identity. */
  id: NewsSourceId
  /** Response format of this source. */
  kind: NewsSourceKind
  /** Human-readable source label. */
  name: string
  /** Public HTTPS address without credentials. */
  url: string
  /** Person whose own posts this source publishes; absent for reporting sources. */
  speaker?: string | undefined
  /** Operator-owned topic label. */
  category: string
  /** Whether manual and scheduled collection includes this source. */
  enabled: boolean
}
/** Persisted collection settings; revision fences concurrent editors. */
export interface NewsSettings {
  revision: number
  sources: NewsSource[]
  autoRefresh: boolean
  intervalMinutes: number
}
/** Source-provided content; collection never implies independent verification. */
export interface NewsArticle {
  id: NewsArticleId
  sourceId: NewsSourceId
  sourceName: string
  category: string
  title: string
  url: string
  summary: string
  content: string
  /** Source-provided HTTPS image, which can be a post screenshot; relevance and usage rights are unverified. */
  imageUrl?: string | undefined
  /** Person who wrote this text when the source publishes their own posts; absent for reports about them. */
  speaker?: string | undefined
  publishedAt: string | null
  firstCollectedAt: string
  lastSeenAt: string
  contentTruncated: boolean
}
/** List rows omit retained article bodies. */
export type NewsArticleRow = Omit<NewsArticle, 'content'>
/** Original article image, ordered as it appears in the article body. */
export interface NewsArticleImage {
  url: string
  sourceUrl: string
  title: string
  alt: string
  /** Number of content lines that precede this image in the article. */
  line: number
}
/** Cached article-body extraction; warnings describe incomplete coverage explicitly. */
export interface NewsArticleMaterials {
  articleId: NewsArticleId
  sourceUrl: string
  fetchedAt: string
  content: string
  images: NewsArticleImage[]
  warnings: ('NO_IMAGES' | 'CONTENT_TRUNCATED' | 'IMAGES_TRUNCATED' | 'RETAINED_POST')[]
}
/** Source dates remain separate from the detail-page retrieval timestamp. */
export interface NewsPreparedArticle {
  article: NewsArticle
  materials: NewsArticleMaterials
}
/** Latest durable result for a configured source. */
export interface NewsSourceStatus {
  id: NewsSourceId
  attemptedAt: string
  lastSuccessAt: string | null
  state: 'succeeded' | 'failed'
  added: number
  seen: number
  skipped: number
  errorCode: string | null
}
/** Date meanings are distinct; published dates with no timezone remain unknown. */
export interface NewsQuery {
  day: 'published-today' | 'collected-today' | 'all'
  sourceId: string
  category: string
  search: string
  offset: number
  limit: number
}
/** One page and the collector state served to the browser and tools. */
export interface NewsSnapshot {
  today: string
  timeZone: string
  settings: NewsSettings
  sources: NewsSourceStatus[]
  collecting: boolean
  failure: string | null
  lastAttemptAt: string | null
  totalStored: number
  totalMatching: number
  rows: NewsArticleRow[]
  query: NewsQuery
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Collection or settings failure with a stable UI-localizable reason. */
    'news/operation-failed': { readonly reason: string }
  }
}
