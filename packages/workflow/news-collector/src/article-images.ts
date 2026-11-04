/** Local copies of original article images: one file per image address, below one directory per article. */
import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { BlockList } from 'node:net'
import { join } from 'node:path'
import { articleUrl, NewsError } from './feed.ts'
import type { NewsArticleId } from './types.ts'

/** Network access used to download images. */
export interface ImageNetwork {
  /** Send one anonymous request; redirect responses are returned to the caller. */
  request: (url: string, init: RequestInit) => Promise<Response>
  /** Resolve every address of one host. */
  addresses: (hostname: string) => Promise<string[]>
}
/** This process's network, which applies the installed proxy policy. */
export const hostNetwork: ImageNetwork = {
  request: (url, init) => fetch(url, init),
  addresses: async hostname => (await lookup(hostname, { all: true })).map(item => item.address),
}

const MEDIA_TYPES = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' } as const
type ImageExtension = keyof typeof MEDIA_TYPES
const MAX_REDIRECTS = 3
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff])
// Article pages choose these addresses, so reserved ranges stay unreachable.
// 198.18.0.0/15 stays open because fake-IP proxies resolve public hosts into it.
const reserved = new BlockList()
const RESERVED_IPV4 = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const
for (const [address, prefix] of RESERVED_IPV4) reserved.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) reserved.addSubnet(address, prefix, 'ipv6')

function stem(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 32)
}
function extensionOf(bytes: Buffer): ImageExtension | undefined {
  const head = bytes.toString('latin1', 0, 12)
  if (bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) return 'jpg'
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png'
  if (head.startsWith('GIF8')) return 'gif'
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'webp'
  return /^[\s\S]{4}ftypavi[fs]/u.test(head) ? 'avif' : undefined
}
async function assertPublicAddress(url: string, network: ImageNetwork): Promise<void> {
  const addresses = await network.addresses(new URL(url).hostname)
  if (addresses.some(address => reserved.check(address, address.includes(':') ? 'ipv6' : 'ipv4'))) {
    throw new NewsError('IMAGE_ADDRESS_BLOCKED', 'Image address resolves to a reserved network')
  }
}
async function readBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new NewsError('IMAGE_TOO_LARGE', 'Image exceeds the configured size limit')
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength
    if (total > maxBytes) throw new NewsError('IMAGE_TOO_LARGE', 'Image exceeds the configured size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function download(
  url: string, page: string, network: ImageNetwork, maxBytes: number, signal: AbortSignal,
): Promise<{ bytes: Buffer; extension: ImageExtension }> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicAddress(current, network)
    const response = await network.request(current, { redirect: 'manual', credentials: 'omit', signal, headers: { accept: 'image/*', referer: page } })
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      const next = location ? articleUrl(location, current) : undefined
      if (!next) throw new NewsError('IMAGE_DOWNLOAD_FAILED', 'Image redirect has no usable address')
      current = next
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new NewsError('IMAGE_DOWNLOAD_FAILED', 'Image server rejected the request')
    }
    const bytes = await readBody(response, maxBytes)
    const extension = extensionOf(bytes)
    if (!extension) throw new NewsError('IMAGE_FORMAT', 'Response is not a supported image')
    return { bytes, extension }
  }
  throw new NewsError('IMAGE_DOWNLOAD_FAILED', 'Image redirected too many times')
}

/** Durable image files for retained articles; concurrent saves of one address share one download. */
export class NewsImageStore {
  private readonly pending = new Map<string, Promise<void>>()
  /**
   * @param root Absolute directory owned by this store.
   * @param network Download transport and address resolution.
   * @param maxBytes Largest accepted image file in bytes.
   */
  constructor(private readonly root: string, private readonly network: ImageNetwork, private readonly maxBytes: number) {}

  /** Find image addresses of one article that have no saved file.
   * @param id Retained article identity.
   * @param urls Image addresses from the article's materials.
   * @returns The addresses still to download, in their given order.
   */
  async missing(id: NewsArticleId, urls: string[]): Promise<string[]> {
    const names = await this.names(id)
    return urls.filter(url => !names.some(name => name.startsWith(`${stem(url)}.`)))
  }
  /** Save one image unless its file exists; only complete, verified images become visible under their final name.
   * @param id Retained article identity.
   * @param url HTTPS image address from the article's materials.
   * @param page Article page sent as the referrer, as a reader's browser would.
   * @param signal Stops the download.
   * @returns Resolution once the file exists. Network and format failures are NewsError; local write failures stay raw.
   */
  async save(id: NewsArticleId, url: string, page: string, signal: AbortSignal): Promise<void> {
    if (!(await this.missing(id, [url])).length) return
    const key = `${id}/${stem(url)}`
    let pending = this.pending.get(key)
    if (!pending) {
      pending = this.fetchAndWrite(id, url, page, signal).finally(() => { this.pending.delete(key) })
      this.pending.set(key, pending)
    }
    await pending
  }
  /** Read one saved image for an image element.
   * @param id Retained article identity.
   * @param url Image address already saved through {@link save}.
   * @returns Data URL whose media type comes from the verified file contents.
   */
  async read(id: NewsArticleId, url: string): Promise<string> {
    const name = (await this.names(id)).find(item => item.startsWith(`${stem(url)}.`))
    if (!name) throw new NewsError('NOT_FOUND', 'Image is no longer saved')
    const extension = name.slice(name.indexOf('.') + 1) as ImageExtension
    return `data:${MEDIA_TYPES[extension]};base64,${(await readFile(join(this.root, id, name))).toString('base64')}`
  }
  /** Delete every saved image of the given articles.
   * @param ids Articles that are no longer retained.
   * @returns Resolution after the directories are gone.
   */
  async remove(ids: NewsArticleId[]): Promise<void> {
    await Promise.all(ids.map(id => rm(join(this.root, id), { recursive: true, force: true })))
  }
  /** Wait for every download in progress to settle.
   * @returns Resolution once no save holds this store's files open.
   */
  async drain(): Promise<void> {
    await Promise.allSettled(this.pending.values())
  }
  private async names(id: NewsArticleId): Promise<string[]> {
    try { return await readdir(join(this.root, id)) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  private async fetchAndWrite(id: NewsArticleId, url: string, page: string, signal: AbortSignal): Promise<void> {
    let image: Awaited<ReturnType<typeof download>>
    try { image = await download(url, page, this.network, this.maxBytes, signal) } catch (error) {
      if (error instanceof NewsError) throw error
      throw new NewsError('IMAGE_DOWNLOAD_FAILED', 'Image could not be downloaded', { cause: error })
    }
    const directory = join(this.root, id)
    await mkdir(directory, { recursive: true })
    const temporary = join(directory, `.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, image.bytes, { mode: 0o600, flag: 'wx' })
      await rename(temporary, join(directory, `${stem(url)}.${image.extension}`))
    } finally { await rm(temporary, { force: true }) }
  }
}
