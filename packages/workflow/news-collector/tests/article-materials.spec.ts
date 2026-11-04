/** Extraction keeps article text and images in reading order and excludes everything around the article. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { expect, it } from 'vitest'
import { extractArticleMaterials } from '../src/article-materials.ts'
import type { NewsArticle, NewsArticleId } from '../src/types.ts'

const article = { id: brandString<NewsArticleId>('news-00000000000000000000000000000001'), url: 'https://news.example.com/a', title: 'Headline' } as NewsArticle
const limits = { maxContentChars: 1000, maxArticleImages: 10 }
const page = (content: string): WebFetchResult => ({ statusCode: 200, url: 'https://news.example.com/a', truncated: false, body: { kind: 'html', content } })
const extract = (content: string, overrides: Partial<NewsArticle> = {}, budget = limits) =>
  extractArticleMaterials(page(content), { ...article, ...overrides }, '2026-11-04T00:00:00.000Z', budget)

it('positions each image between the paragraphs that surround it', () => {
  const materials = extract(`<article><p>First</p><p>Second</p>
    <p><img src="/one.jpg" alt=" Caption "></p><p>Third</p><img src="/two.jpg" title="Titled"><img src="/three.jpg"></article>`)
  expect(materials.content).toBe('First\nSecond\nThird')
  expect(materials.images.map(image => [image.url, image.line, image.alt])).toEqual([
    ['https://news.example.com/one.jpg', 2, 'Caption'], ['https://news.example.com/two.jpg', 3, 'Titled'], ['https://news.example.com/three.jpg', 3, ''],
  ])
  expect(materials.images[0]).toMatchObject({ sourceUrl: 'https://news.example.com/a', title: 'Headline' })
  expect(materials.warnings).toEqual([])
})

it('recognizes the IT Home body and prefers its lazy image over the placeholder', () => {
  const materials = extract(`<div id="nav"><img src="https://img.ithome.com/logo.png"></div><div class="post_content " id="paragraph"><p>Body</p>
    <p><img src="//img.ithome.com/images/v2/t.png" data-original="https://img.ithome.com/news/1.jpg?x-bce-process=image/format,f_auto" width="720" height="405"></p></div><div>Footer text that is much longer than the body</div>`)
  expect(materials.content).toBe('Body')
  expect(materials.images.map(image => image.url)).toEqual(['https://img.ithome.com/news/1.jpg?x-bce-process=image/format,f_auto'])
})

it('saves the original of a Qiniu thumbnail and keeps other query strings', () => {
  const materials = extract('<article>Text<img src="https://cdn.example.com/a.png?imageView2/2/w/680"><img src="https://cdn.example.com/b.png?imageMogr2/thumbnail/640x"><img src="https://cdn.example.com/c.png?v=2"></article>')
  expect(materials.images.map(image => image.url)).toEqual(['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png', 'https://cdn.example.com/c.png?v=2'])
})

it('reads lazy and responsive sources, drops duplicates, vector files and unusable addresses', () => {
  const materials = extract(`<article>Text
    <img data-src="https://cdn.example.com/lazy.jpg"><img data-lazy-src="https://cdn.example.com/lazy2.jpg">
    <img srcset="https://cdn.example.com/s.jpg 320w, https://cdn.example.com/l.jpg 1280w"><img srcset="https://cdn.example.com/plain.jpg, https://cdn.example.com/plain2.jpg">
    <img src="https://cdn.example.com/lazy.jpg"><img src="https://cdn.example.com/logo.svg"><img src="http://cdn.example.com/plain-http.jpg"><img></article>`)
  expect(materials.images.map(image => image.url)).toEqual(['https://cdn.example.com/lazy.jpg', 'https://cdn.example.com/lazy2.jpg', 'https://cdn.example.com/l.jpg', 'https://cdn.example.com/plain.jpg'])
})

it('keeps a paragraph whole around a decorative icon and leaves out surrounding regions', () => {
  const materials = extract(`<article><header><img src="/author.jpg">Byline</header><p>Before <img src="/emoji.png" width="20" height="20"> after <img src="/rule.png" height="8"></p>
    <aside><img src="/ad.jpg">Sponsored</aside><div class="related-news"><img src="/related.jpg">Related</div><div hidden>Hidden</div><div aria-hidden="true">Masked</div><!-- note --><script>x()</script></article>`)
  expect(materials.content).toBe('Before after')
  expect(materials.warnings).toEqual(['NO_IMAGES'])
})

it('falls back to the page image, then the collected image, only when the body has none', () => {
  const body = '<article>Text</article>'
  expect(extract(`<head><meta property="og:image" content="https://cdn.example.com/og.jpg"></head>${body}`, { imageUrl: 'https://cdn.example.com/card.jpg' }).images)
    .toMatchObject([{ url: 'https://cdn.example.com/og.jpg', line: 0, alt: 'Headline' }])
  expect(extract(body, { imageUrl: 'https://cdn.example.com/card.jpg' }).images).toMatchObject([{ url: 'https://cdn.example.com/card.jpg', line: 0 }])
  expect(extract('<head><meta property="og:image" content="https://cdn.example.com/og.jpg"></head><article>Text<img src="/in-body.jpg"></article>').images)
    .toMatchObject([{ url: 'https://news.example.com/in-body.jpg' }])
})

it('chooses the most specific and then the longest container', () => {
  expect(extract('<main>Main text</main><article>Short</article><article>The longer article</article>').content).toBe('The longer article')
  expect(extract('<article>Article text</article><div itemprop="articleBody">Declared body</div>').content).toBe('Declared body')
  expect(extract('<article>Article text</article><div id="dt_content">Legacy body</div>').content).toBe('Legacy body')
  expect(extract('<main>Main text</main>').content).toBe('Main text')
  expect(extract('<article>Short<img src="/a.jpg"></article><article>The longer article<img src="/b.jpg"></article>').images).toMatchObject([{ url: 'https://news.example.com/b.jpg' }])
})

it('reports truncation explicitly', () => {
  const materials = extract('<article>Long text<img src="/1.jpg"><img src="/2.jpg"></article>', {}, { maxContentChars: 4, maxArticleImages: 1 })
  expect(materials.content).toBe('Long')
  expect(materials.images).toHaveLength(1)
  expect(materials.warnings).toEqual(['IMAGES_TRUNCATED', 'CONTENT_TRUNCATED'])
})

it('refuses documents without a readable article', () => {
  expect(() => extractArticleMaterials({ ...page(''), body: { kind: 'text', content: 'plain' } }, article, '2026-11-04T00:00:00.000Z', limits)).toThrow(expect.objectContaining({ code: 'ARTICLE_NOT_HTML' }))
  expect(() => extractArticleMaterials({ ...page('<article>Text</article>'), url: 'http://news.example.com/a' }, article, '2026-11-04T00:00:00.000Z', limits)).toThrow(expect.objectContaining({ code: 'ARTICLE_URL_INVALID' }))
  expect(() => extract('<div>No container</div>')).toThrow(expect.objectContaining({ code: 'ARTICLE_BODY_MISSING' }))
  expect(() => extract('<article>  <img src="/only.jpg">  </article>')).toThrow(expect.objectContaining({ code: 'ARTICLE_BODY_MISSING' }))
})
