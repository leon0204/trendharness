/** Discover image candidates in retrieved report pages and retained news articles; no fabricated URLs or image generation. */
import { createHash } from 'node:crypto'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { NewsArticle } from '@deepseek-ai/dsh-news-collector'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { httpsUrl, NewsVideoError, type NewsImage, type NewsImageId } from './plan.ts'

const UNSUPPORTED_IMAGE = /\.(?:svg|gif)(?:[?#]|$)/iu

/** Assign a stable identity shared by prepared materials and optional discovery.
 * @param page Original article page.
 * @param url Original image address.
 * @param title Source title.
 * @param alt Source caption or alternative text.
 * @returns Image candidate for conversation retention.
 */
export function imageCandidate(page: string, url: string, title: string, alt: string): NewsImage {
  return { id: brandString<NewsImageId>(`image-${createHash('sha256').update(JSON.stringify([page, url])).digest('hex').slice(0, 24)}`),
    url, sourceUrl: page, title, alt }
}

/** Read the image a retained article carries, without fetching the article page.
 * @param article Retained article, whose URL becomes the candidate's source page.
 * @returns Candidate captioned by the article title, or undefined when the article has no image in a supported format;
 *   no license or visual accuracy is inferred.
 */
export function articleImage(article: Pick<NewsArticle, 'url' | 'title' | 'imageUrl'>): NewsImage | undefined {
  if (!article.imageUrl || UNSUPPORTED_IMAGE.test(article.imageUrl)) return undefined
  return imageCandidate(article.url, article.imageUrl, article.title, '')
}

/** Read original image links and captions, bounded by the caller's candidate budget.
 * @param result Actual retrieved HTML and final URL.
 * @param limit Maximum candidates from this page.
 * @returns HTTPS images with their source page; no license or visual accuracy is inferred.
 */
export function extractImages(result: WebFetchResult, limit: number): NewsImage[] {
  if (result.statusCode < 200 || result.statusCode >= 300 || result.body.kind !== 'html') {
    throw new NewsVideoError('IMAGE_PAGE_UNAVAILABLE', '图片来源未返回可读取的网页，请更换原文或官方资料页。')
  }
  const page = httpsUrl.parse(result.url)
  const candidates: { url: string; alt: string; rank: number }[] = []
  let title = new URL(page).hostname
  function visit(node: DefaultTreeAdapterMap['node'], article: boolean): void {
    if ('tagName' in node) {
      const attrs = new Map(node.attrs.map(item => [item.name, item.value]))
      if (['nav', 'header', 'footer', 'aside', 'script', 'style'].includes(node.tagName)) return
      article ||= ['article', 'main'].includes(node.tagName)
      if (node.tagName === 'title') title = node.childNodes.map(child => 'value' in child ? child.value : '').join('').trim() || title
      const meta = attrs.get('property') ?? attrs.get('name')
      const source = node.tagName === 'meta' && ['og:image', 'twitter:image', 'og:image:url'].includes(meta ?? '')
        ? attrs.get('content')
        : node.tagName === 'img' ? attrs.get('data-original') ?? attrs.get('data-src') ?? attrs.get('src') : undefined
      if (source) {
        let absolute: string
        try { absolute = new URL(source, page).href } catch (_invalidImageUrl) { return }
        const safe = httpsUrl.safeParse(absolute)
        const width = Number(attrs.get('width'))
        const height = Number(attrs.get('height'))
        const tiny = width > 0 && width < 160 || height > 0 && height < 100
        if (safe.success && !tiny && !UNSUPPORTED_IMAGE.test(safe.data)) {
          candidates.push({ url: safe.data, alt: (attrs.get('alt') ?? '').trim().slice(0, 2000), rank: node.tagName === 'meta' ? 0 : article ? 1 : 2 })
        }
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, article)
  }
  visit(parse(result.body.content), false)
  const seen = new Set<string>()
  return candidates.sort((a, b) => a.rank - b.rank).filter((candidate) => {
    if (seen.has(candidate.url)) return false
    seen.add(candidate.url)
    return true
  }).slice(0, limit).map(candidate => imageCandidate(page, candidate.url, title.slice(0, 2000), candidate.alt))
}
