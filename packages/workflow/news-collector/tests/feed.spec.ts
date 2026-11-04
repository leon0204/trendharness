/** Feed dates and URLs remain source facts rather than collection-time guesses. */
import Parser from 'rss-parser'
import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { articleUrl, imageAddress, parseFeed, publicationDate } from '../src/feed.ts'
import { settingsSchema, sourceSchema } from '../src/storage.ts'
import type { NewsSource, NewsSourceId } from '../src/types.ts'

const source: NewsSource = { id: brandString<NewsSourceId>('sample'), kind: 'feed', name: 'Sample', category: '科技', url: 'https://example.com/feed', enabled: true }
const limits = { maxItemsPerFeed: 10, maxContentChars: 200 }
const now = '2026-11-02T03:00:00.000Z'

it('parses RSS and Atom into attributed text and canonical URL identities', async () => {
  const rss = await parseFeed('<rss version="2.0"><channel><title>News</title><item><title>新品</title><link>https://example.com/a?utm_source=rss#top</link><pubDate>Mon, 02 Nov 2026 08:00:00 +0800</pubDate><description><![CDATA[<p>正文</p>]]></description></item></channel></rss>', source, now, limits)
  const atom = await parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>News</title><entry><title>新品</title><id>a</id><link href="https://example.com/a"/><published>2026-11-02T00:00:00Z</published><updated>2026-11-03T00:00:00Z</updated><summary>正文</summary></entry></feed>', source, now, limits)
  expect(rss.articles[0]).toMatchObject({ title: '新品', url: 'https://example.com/a', content: '正文', publishedAt: '2026-11-02T00:00:00.000Z', firstCollectedAt: now, sourceName: 'Sample' })
  expect(atom.articles[0]?.id).toBe(rss.articles[0]?.id)
  expect(atom.articles[0]?.publishedAt).toBe('2026-11-02T00:00:00.000Z')
  const updatedOnly = await parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>News</title><entry><title>旧闻更新</title><id>a</id><link href="https://example.com/a"/><updated>2026-11-02T00:00:00Z</updated></entry></feed>', source, now, limits)
  expect(updatedOnly.articles[0]?.publishedAt).toBeNull()
})

it('preserves unknown dates, skips unsafe links and bounds retained text', async () => {
  const result = await parseFeed(`<rss version="2.0"><channel><title>News</title><item><title>未知日期</title><link>/a</link><description>${'字'.repeat(250)}</description></item><item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>`, source, now, limits)
  expect(result.skipped).toBe(1)
  expect(result.articles[0]).toMatchObject({ publishedAt: null, contentTruncated: true })
  expect(result.articles[0]?.content.length).toBe(200)
  for (const value of [undefined, 'invalid', '2026-11-02 10:00:00']) expect(publicationDate(value)).toBeNull()
  expect(articleUrl('https://user:password@example.com/a', source.url)).toBeUndefined()
  expect(articleUrl('https://example.com/a?id=2&utm_source=rss', source.url)).toBe('https://example.com/a?id=2')
})

it('rejects broken feeds, external entities and duplicate source settings', async () => {
  await expect(parseFeed('<html>not a feed</html>', source, now, limits)).rejects.toMatchObject({ code: 'INVALID_FEED' })
  await expect(parseFeed('<!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss/>', source, now, limits)).rejects.toMatchObject({ code: 'INVALID_FEED' })
  expect(() => settingsSchema.parse({ revision: 0, sources: [source, source], intervalMinutes: 30, autoRefresh: false })).toThrow()
})

it('keeps the widest source image, ignores other media and rejects unsafe image addresses', async () => {
  const wrap = (item: string) => `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>News</title><item><title>图</title><link>https://example.com/a</link>${item}</item></channel></rss>`
  const image = async (item: string) => (await parseFeed(wrap(item), source, now, limits)).articles[0]?.imageUrl
  await expect(image('<media:content url="https://example.com/s.jpg" width="140"/><media:content url="https://example.com/l.jpg" width="460"/>')).resolves.toBe('https://example.com/l.jpg')
  await expect(image('<media:content url="https://example.com/v.mp4" type="video/mp4"/><media:thumbnail url="https://example.com/t.jpg"/>')).resolves.toBe('https://example.com/t.jpg')
  await expect(image('<media:content url="https://example.com/m.jpg" medium="image"/>')).resolves.toBe('https://example.com/m.jpg')
  await expect(image('<enclosure url="https://example.com/e.jpg" type="image/jpeg" length="1"/>')).resolves.toBe('https://example.com/e.jpg')
  await expect(image('<enclosure url="https://example.com/a.mp3" type="audio/mpeg" length="1"/>')).resolves.toBeUndefined()
  await expect(image('<description><![CDATA[<p><img alt="x" src="/inline.png"></p>]]></description>')).resolves.toBe('https://example.com/inline.png')
  await expect(image('<content:encoded><![CDATA[<img src="https://example.com/full.png">]]></content:encoded>')).resolves.toBe('https://example.com/full.png')
  await expect(image('<media:content url="http://example.com/plain.jpg"/>')).resolves.toBeUndefined()
  await expect(image('')).resolves.toBeUndefined()
  const article = (await parseFeed(wrap(''), { ...source, speaker: '特朗普' }, now, limits)).articles[0]
  expect(article?.speaker).toBe('特朗普')
  expect(imageAddress(null, source.url)).toBeUndefined()
})

it('validates source kinds and treats settings saved before kinds existed as feeds', () => {
  const { kind: _kind, ...legacy } = source
  expect(sourceSchema.parse(legacy).kind).toBe('feed')
  expect(sourceSchema.safeParse({ ...source, kind: 'xtracker', url: 'https://xtracker.polymarket.com/api/users/elonmusk' }).success).toBe(false)
  expect(sourceSchema.safeParse({ ...source, kind: 'xtracker', url: 'https://xtracker.polymarket.com/api/users/elonmusk/posts' }).success).toBe(true)
  expect(sourceSchema.safeParse({ ...source, kind: 'unknown' }).success).toBe(false)
})

it('counts unusable entries and rejects a feed without any usable article', async () => {
  const wrap = (items: string) => `<rss version="2.0"><channel><title>News</title>${items}</channel></rss>`
  const usable = '<item><title>可用</title><link>https://example.com/a</link></item>'
  await expect(parseFeed(wrap(`${usable}<item><link>https://example.com/b</link></item><item><title>无链接</title></item>`), source, now, limits)).resolves.toMatchObject({ skipped: 2 })
  await expect(parseFeed(wrap('<item><title>无链接</title></item>'), source, now, limits)).rejects.toMatchObject({ code: 'INVALID_ITEMS' })
  const decoded = vi.spyOn(Parser.prototype, 'parseString')
  decoded.mockResolvedValueOnce({})
  await expect(parseFeed(wrap(''), source, now, limits)).rejects.toMatchObject({ code: 'INVALID_FEED' })
  decoded.mockResolvedValueOnce({ items: [{ title: 7 }, { title: '可用', link: 'https://example.com/a' }] })
  await expect(parseFeed(wrap(''), source, now, limits)).resolves.toMatchObject({ skipped: 1 })
  decoded.mockRestore()
  expect(articleUrl('https://[broken', source.url)).toBeUndefined()
  expect(publicationDate('not a date GMT')).toBeNull()
  const media = (order: string) => parseFeed(`<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>News</title><item><title>图</title><link>https://example.com/a</link>${order}</item></channel></rss>`, source, now, limits)
  const plain = '<media:content url="https://example.com/plain.jpg"/>', wide = '<media:content url="https://example.com/wide.jpg" width="10"/>'
  await expect(media(plain + wide)).resolves.toMatchObject({ articles: [{ imageUrl: 'https://example.com/wide.jpg' }] })
  await expect(media(wide + plain)).resolves.toMatchObject({ articles: [{ imageUrl: 'https://example.com/wide.jpg' }] })
})
