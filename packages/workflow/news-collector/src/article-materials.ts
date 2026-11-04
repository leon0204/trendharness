/** Deterministic article-body extraction; navigation and unrelated page images are excluded. */
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { articleUrl, NewsError } from './feed.ts'
import type { NewsArticle, NewsArticleMaterials } from './types.ts'

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']
const excluded = new Set(['nav', 'header', 'footer', 'aside', 'script', 'style', 'noscript', 'form', 'button', 'svg'])
const blocks = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'figure', 'figcaption', 'br', 'tr'])
// Qiniu resize parameters select one display size; the address without them serves the original file.
const QINIU_RESIZE = /^image(?:View2|Mogr2)\//u
function attrs(node: Element): Map<string, string> { return new Map(node.attrs.map(item => [item.name, item.value])) }
function skip(node: Element): boolean {
  const attributes = attrs(node)
  return excluded.has(node.tagName) || attributes.has('hidden') || attributes.get('aria-hidden') === 'true'
    || /(?:^|[\s_-])(?:advertisement|related|recommend|comments|share|social)(?:$|[\s_-])/iu.test(`${attributes.get('id') ?? ''} ${attributes.get('class') ?? ''}`)
}
/** List a subtree's text and image elements in reading order. */
function parts(node: Node): (string | Element)[] {
  if ('value' in node) return [node.value]
  if ('tagName' in node && skip(node)) return []
  if ('tagName' in node && node.tagName === 'img') return [node]
  if (!('childNodes' in node)) return []
  const content = node.childNodes.flatMap(parts)
  return 'tagName' in node && blocks.has(node.tagName) ? ['\n', ...content, '\n'] : content
}
function textLength(node: Node): number {
  return parts(node).reduce((total, part) => total + (typeof part === 'string' ? part.length : 0), 0)
}
function lines(value: string): string[] {
  return value.split('\n').map(line => line.replace(/\s+/gu, ' ').trim()).filter(Boolean)
}
function isContentImage(node: Element): boolean {
  const a = attrs(node)
  const width = Number(a.get('width')); const height = Number(a.get('height'))
  return !(width > 0 && width < 160 || height > 0 && height < 100)
}
function originalImage(url: string): string {
  const parsed = new URL(url)
  if ([...parsed.searchParams.keys()].some(key => QINIU_RESIZE.test(key))) parsed.search = ''
  return parsed.href
}
function source(node: Element): string | undefined {
  const a = attrs(node)
  const lazy = a.get('data-original') || a.get('data-src') || a.get('data-lazy-src')
  if (lazy) return lazy
  const srcset = a.get('data-srcset') || a.get('srcset')
  const largest = srcset?.split(',').map(entry => entry.trim().split(/\s+/u))
    .sort((a, b) => Number.parseFloat(b[1] ?? '0') - Number.parseFloat(a[1] ?? '0'))[0]?.[0]
  return largest || a.get('src')
}

/** Extract text and ordered image addresses from a recognized article container.
 * @param result Complete HTML response, not an image URL or a partial response.
 * @param article Original retained metadata; publication dates are not inferred from retrieval.
 * @param fetchedAt Retrieval timestamp for cache freshness.
 * @param limits Content and image budgets supplied by plugin configuration.
 * @returns Material packet with explicit truncation and missing-image warnings.
 */
export function extractArticleMaterials(result: WebFetchResult, article: NewsArticle, fetchedAt: string,
  limits: { maxContentChars: number; maxArticleImages: number }): NewsArticleMaterials {
  if (result.body.kind !== 'html') throw new NewsError('ARTICLE_NOT_HTML', 'Article URL did not return an HTML document')
  const resolvedPage = articleUrl(result.url, article.url)
  if (!resolvedPage) throw new NewsError('ARTICLE_URL_INVALID', 'Article redirected to an unsupported URL')
  const page: string = resolvedPage
  const doc = parse(result.body.content)
  const containers: { node: Element; rank: number }[] = []
  let metadataImage: string | undefined
  function find(node: Node): void {
    if ('tagName' in node) {
      if (skip(node)) return
      const a = attrs(node)
      if (node.tagName === 'meta' && a.get('property') === 'og:image') metadataImage = a.get('content')
      const rank = a.get('id') === 'dt_content' || a.get('id') === 'paragraph' || a.get('itemprop') === 'articleBody' ? 0
        : node.tagName === 'article' ? 1 : node.tagName === 'main' ? 2 : -1
      if (rank >= 0) containers.push({ node, rank })
    }
    if ('childNodes' in node) node.childNodes.forEach(find)
  }
  find(doc)
  const body = containers.sort((a, b) => a.rank - b.rank || textLength(b.node) - textLength(a.node))[0]?.node
  if (!body) throw new NewsError('ARTICLE_BODY_MISSING', 'Article text could not be located; open the original page or try again')
  const images: NewsArticleMaterials['images'] = []
  const seen = new Set<string>()
  function add(raw: string | undefined, alt: string, line: number): void {
    const resolved = raw ? articleUrl(raw, page) : undefined
    const url = resolved && originalImage(resolved)
    if (!url || seen.has(url) || /\.svg(?:[?#]|$)/iu.test(url)) return
    seen.add(url)
    images.push({ url, sourceUrl: page, title: article.title.slice(0, 2000), alt: alt.trim().slice(0, 2000), line })
  }
  const retained: string[] = []
  let pending = ''
  for (const part of parts(body)) {
    if (typeof part === 'string') { pending += part; continue }
    // Only a kept image divides a paragraph; a decorative icon stays inline with its text.
    if (!isContentImage(part)) continue
    retained.push(...lines(pending))
    pending = ''
    const a = attrs(part)
    add(source(part), a.get('alt') || a.get('title') || '', retained.length)
  }
  retained.push(...lines(pending))
  const content = retained.join('\n')
  if (!content) throw new NewsError('ARTICLE_BODY_MISSING', 'Article body is empty or requires browser rendering')
  if (!images.length) add(metadataImage ?? article.imageUrl, article.title, 0)
  const warnings: NewsArticleMaterials['warnings'] = []
  if (!images.length) warnings.push('NO_IMAGES')
  if (images.length > limits.maxArticleImages) warnings.push('IMAGES_TRUNCATED')
  if (content.length > limits.maxContentChars) warnings.push('CONTENT_TRUNCATED')
  return { articleId: article.id, sourceUrl: page, fetchedAt, content: content.slice(0, limits.maxContentChars),
    images: images.slice(0, limits.maxArticleImages), warnings }
}
