/** Stable resource addresses for news pages and article details. */
import type { NewsQuery } from '@deepseek-ai/dsh-news-collector/client'
/** Encode a page selection as a resource address.
 * @param query Current page filters.
 * @returns Framework resource address; no source URLs are fetched by the browser.
 */
export function newsAddress(query: NewsQuery): string {
  const url = new URL('dsh-resource://news-list/page')
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value))
  return url.href
}
/** Read only the known filter vocabulary from an owned resource address.
 * @param address Address built by newsAddress.
 * @returns Query validated by the Host before use.
 */
export function newsQuery(address: string): NewsQuery {
  const values = new URL(address).searchParams
  const day = values.get('day')
  return { day: day === 'all' || day === 'collected-today' ? day : 'published-today',
    sourceId: values.get('sourceId') ?? '', category: values.get('category') ?? '', search: values.get('search') ?? '',
    offset: Number(values.get('offset') ?? 0), limit: Number(values.get('limit') ?? 20) }
}
