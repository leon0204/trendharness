// @vitest-environment jsdom
/** The news page shows source images and speakers, and the editor saves source kinds. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { NewsArticleMaterials, NewsArticleRow, NewsArticleId, NewsPreparedArticle, NewsSettings, NewsSnapshot, NewsSource, NewsSourceId } from '@deepseek-ai/dsh-news-collector/client'
import { NewsPage, type NewsPageProps } from '../src/client/NewsPage.tsx'

afterEach(cleanup)

const row = (id: string, title: string, extra: Partial<NewsArticleRow> = {}): NewsArticleRow => ({ id: id as NewsArticleId, sourceId: 'trump' as NewsSourceId, sourceName: '特朗普 Truth Social',
  category: '人物发言', title, url: `https://example.com/${id}`, summary: `${title} excerpt`, publishedAt: '2026-11-04T00:00:40.000Z', firstCollectedAt: '2026-11-04T01:00:00.000Z',
  lastSeenAt: '2026-11-04T01:00:00.000Z', contentTruncated: false, ...extra })
const sources: NewsSource[] = [
  { id: 'trump' as NewsSourceId, kind: 'factbase', name: '特朗普 Truth Social', speaker: '特朗普', url: 'https://rollcall.com/api', category: '人物发言', enabled: true },
  { id: 'musk' as NewsSourceId, kind: 'xtracker', name: '马斯克 X', url: 'https://xtracker.polymarket.com/api/users/elonmusk/posts', category: '人物发言', enabled: true },
  { id: 'wscn' as NewsSourceId, kind: 'wallstreetcn', name: '华尔街见闻', url: 'https://api.example.com/search', category: '人物报道', enabled: true },
]
const data: NewsSnapshot = { today: '2026-11-04', timeZone: 'Asia/Shanghai', settings: { revision: 3, autoRefresh: true, intervalMinutes: 30, sources },
  sources: [
    { id: sources[1]!.id, attemptedAt: '2026-11-04T01:00:00.000Z', lastSuccessAt: null, state: 'failed', added: 0, seen: 0, skipped: 0, errorCode: 'AUTHOR_CHECK_FAILED' },
    { id: sources[2]!.id, attemptedAt: '2026-11-04T01:00:00.000Z', lastSuccessAt: null, state: 'failed', added: 0, seen: 0, skipped: 0, errorCode: 'INVALID_RESPONSE' },
  ],
  collecting: false, failure: null, lastAttemptAt: '2026-11-04T01:00:00.000Z', totalStored: 2, totalMatching: 2, query: { day: 'all', sourceId: '', category: '', search: '', offset: 0, limit: 20 },
  rows: [row('news-post', 'Own post', { speaker: '特朗普', imageUrl: 'https://media.example.com/card.jpg' }), row('news-report', 'A report')] }

const prepared = (materials: Partial<NewsArticleMaterials> = {}): NewsPreparedArticle => ({ article: { ...data.rows[0]!, content: 'Saved excerpt' },
  materials: { articleId: data.rows[0]!.id, sourceUrl: data.rows[0]!.url, fetchedAt: '2026-11-04T01:00:00.000Z', warnings: [],
    content: 'First paragraph\nSecond paragraph', images: [
      { url: 'https://cdn.example.com/1.png?a=b', sourceUrl: data.rows[0]!.url, title: 'Own post', alt: 'Chart', line: 1 },
      { url: 'https://cdn.example.com/2.png', sourceUrl: data.rows[0]!.url, title: 'Own post', alt: '', line: 2 },
    ], ...materials } })
type Snapshot = { status: string; value?: unknown }
interface Details { materials?: Snapshot; image?: (address: string) => Snapshot }
function mount(details: Details = {}) {
  const saveSources = vi.fn<(settings: NewsSettings) => Promise<null>>(async () => null)
  const useResource = (address: string): Snapshot => {
    if (address.includes('news-materials')) return details.materials ?? { status: 'live', value: prepared() }
    if (address.includes('news-image')) return details.image?.(address) ?? { status: 'live', value: `data:image/png;base64,${encodeURIComponent(new URL(address).searchParams.get('url')!)}` }
    return address.includes('news-article') ? { status: 'live', value: { ...data.rows[0]!, content: 'Saved excerpt' } } : { status: 'live', value: data }
  }
  const t = (key: string, values?: Record<string, string>) => values?.speaker ? `${key}:${values.speaker}` : key
  const props = { t, useResource, saveSources, collect: async () => null, create: () => {} } as never as NewsPageProps
  render(<NewsPage {...props} />)
  return { saveSources }
}

it('shows source images and speakers without fetching with a referrer, and keeps the text after a failed image', () => {
  mount()
  const cards = screen.getAllByRole('article')
  const image = cards[0]!.querySelector('img')!
  expect(image.getAttribute('src')).toBe('https://media.example.com/card.jpg')
  expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(image.getAttribute('loading')).toBe('lazy')
  expect(within(cards[0]!).getByText(/speakerPost:特朗普/u)).toBeTruthy()
  expect(cards[1]!.querySelector('img')).toBeNull()
  expect(within(cards[1]!).queryByText(/speakerPost/u)).toBeNull()
  fireEvent.error(image)
  expect(cards[0]!.querySelector('img')).toBeNull()
  expect(within(cards[0]!).getByText('Own post')).toBeTruthy()
})

const openDetails = async (details: Details = {}) => {
  mount(details)
  fireEvent.click(screen.getByRole('button', { name: 'Own post' }))
  return screen.findByRole('dialog')
}

it('shows the full article with saved images at their original positions', async () => {
  const dialog = await openDetails()
  expect(within(dialog).getByText(/speakerPost:特朗普/u)).toBeTruthy()
  const order = [...dialog.querySelectorAll('p, img')].map(node => node.tagName === 'IMG' ? node.getAttribute('src') : node.textContent).filter(item => !item?.includes('speakerPost'))
  expect(order).toEqual(['First paragraph', `data:image/png;base64,${encodeURIComponent('https://cdn.example.com/1.png?a=b')}`, 'Second paragraph', `data:image/png;base64,${encodeURIComponent('https://cdn.example.com/2.png')}`])
  expect(dialog.querySelector('img')?.getAttribute('alt')).toBe('Chart')
  expect(within(dialog).queryByText('Saved excerpt')).toBeNull()
  expect(within(dialog).queryByText('excerptHint')).toBeNull()
})

it('marks retained posts and shortened articles', async () => {
  const dialog = await openDetails({ materials: { status: 'live', value: prepared({ images: [], warnings: ['RETAINED_POST', 'NO_IMAGES', 'IMAGES_TRUNCATED', 'CONTENT_TRUNCATED'] }) } })
  for (const notice of ['excerptHint', 'imagesTruncated', 'truncated']) expect(within(dialog).getByText(notice)).toBeTruthy()
})

it('keeps the article readable while one image loads or fails, and retries that image', async () => {
  const seen: string[] = []
  const dialog = await openDetails({ image: (address) => {
    seen.push(address)
    if (address.includes(encodeURIComponent('/1.png'))) return address.includes('retry=0') ? { status: 'failed' } : { status: 'live', value: 'data:image/png;base64,AA==' }
    return { status: 'loading' }
  } })
  expect(within(dialog).getByRole('alert').textContent).toContain('imageError')
  const original = within(dialog).getByRole('link', { name: 'openImage' })
  expect(original.getAttribute('href')).toBe('https://cdn.example.com/1.png?a=b')
  expect(original.getAttribute('rel')).toBe('noopener noreferrer')
  expect(dialog.querySelector('[aria-busy="true"]')).toBeTruthy()
  expect(within(dialog).getByText('First paragraph')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'retry' }))
  await waitFor(() => { expect(dialog.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AA==') })
  expect(seen.some(address => address.includes('retry=1'))).toBe(true)
})

it('shows the saved excerpt and collected image while the original loads', async () => {
  const dialog = await openDetails({ materials: { status: 'loading' } })
  expect(within(dialog).getByText('Saved excerpt')).toBeTruthy()
  expect(within(dialog).getByText('excerptHint')).toBeTruthy()
  expect(within(dialog).getByText('preparing')).toBeTruthy()
  expect(dialog.querySelector('img')?.getAttribute('src')).toBe('https://media.example.com/card.jpg')
  expect(within(dialog).queryByRole('alert')).toBeNull()
})

it('keeps the saved excerpt and offers a retry when the original cannot be read', async () => {
  const dialog = await openDetails({ materials: { status: 'failed' } })
  expect(within(dialog).getByRole('alert').textContent).toContain('detailError')
  expect(within(dialog).getByText('Saved excerpt')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'retry' }))
  expect(within(dialog).getByRole('alert')).toBeTruthy()
})

it('reports new source failures in collection status', () => {
  mount()
  expect(screen.getByText(/AUTHOR_CHECK_FAILED/u)).toBeTruthy()
  expect(screen.getByText(/INVALID_RESPONSE/u)).toBeTruthy()
})

it('edits source kinds and speakers and starts a new source as a feed', async () => {
  const { saveSources } = mount()
  fireEvent.click(screen.getByRole('button', { name: 'settings' }))
  const dialog = await screen.findByRole('dialog')
  const kinds = within(dialog).getAllByRole('combobox')
  expect(kinds.map(item => (item as HTMLSelectElement).value)).toEqual(['factbase', 'xtracker', 'wallstreetcn'])
  fireEvent.change(kinds[2]!, { target: { value: 'feed' } })
  const speakers = within(dialog).getAllByLabelText('speaker')
  fireEvent.change(speakers[0]!, { target: { value: '' } })
  fireEvent.change(speakers[1]!, { target: { value: '马斯克' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'addSource' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'save' }))
  await waitFor(() => { expect(saveSources).toHaveBeenCalledOnce() })
  const saved = saveSources.mock.calls[0]![0].sources
  expect(saved.map(source => source.kind)).toEqual(['factbase', 'xtracker', 'feed', 'feed'])
  expect(saved[0]!.speaker).toBeUndefined()
  expect(saved[1]!.speaker).toBe('马斯克')
})
