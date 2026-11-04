/** Saved images keep original bytes, stay inside the article directory and refuse unsafe or incomplete downloads. */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { hostNetwork, NewsImageStore, type ImageNetwork } from '../src/article-images.ts'
import type { NewsArticleId } from '../src/types.ts'

const id = brandString<NewsArticleId>('news-00000000000000000000000000000001')
const page = 'https://news.example.com/a'
const image = 'https://cdn.example.com/a.jpg'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1])
const signal = () => new AbortController().signal

async function store(request: ImageNetwork['request'], maxBytes = 1000, addresses: ImageNetwork['addresses'] = async () => ['93.184.216.34']) {
  const root = await mkdtemp(join(tmpdir(), 'news-images-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return { root, images: new NewsImageStore(root, { request, addresses }, maxBytes) }
}
const served = (bytes: Uint8Array) => new Response(bytes.slice())

it('saves original bytes once, names them by format and reads them as a data URL', async () => {
  const request = vi.fn<ImageNetwork['request']>(async () => served(JPEG))
  const { root, images } = await store(request)
  expect(await images.missing(id, [image])).toEqual([image])
  await images.save(id, image, page, signal())
  await images.save(id, image, page, signal())
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', credentials: 'omit', headers: { referer: page } })
  expect(await images.missing(id, [image, 'https://cdn.example.com/b.jpg'])).toEqual(['https://cdn.example.com/b.jpg'])
  expect((await readdir(join(root, id))).map(name => name.split('.')[1])).toEqual(['jpg'])
  expect(await images.read(id, image)).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`)
})

it('shares one download between concurrent saves and drains it', async () => {
  let release!: (value: Response) => void
  const request = vi.fn<ImageNetwork['request']>(() => new Promise((resolve) => { release = resolve }))
  const { images } = await store(request)
  const saves = [images.save(id, image, page, signal()), images.save(id, image, page, signal())]
  await vi.waitFor(() => { expect(request).toHaveBeenCalledOnce() })
  const drained = images.drain()
  release(served(PNG))
  await Promise.all([...saves, drained])
  expect(await images.read(id, image)).toMatch(/^data:image\/png;base64,/u)
})

it.each([
  ['gif', Buffer.from('GIF89a-frames'), 'image/gif'],
  ['webp', Buffer.from('RIFF....WEBPVP8 '), 'image/webp'],
  ['avif', Buffer.from('....ftypavif....'), 'image/avif'],
])('recognizes %s from its contents', async (_name, bytes, mediaType) => {
  const { images } = await store(async () => served(bytes))
  await images.save(id, image, page, signal())
  expect((await images.read(id, image)).startsWith(`data:${mediaType};base64,`)).toBe(true)
})

it('rejects responses that are not supported images and writes nothing', async () => {
  for (const body of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('<html>blocked</html>'), Buffer.alloc(0)]) {
    const { root, images } = await store(async () => served(body))
    await expect(images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_FORMAT' })
    await expect(readdir(root)).resolves.toEqual([])
  }
  const { images } = await store(async () => new Response(null))
  await expect(images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_FORMAT' })
})

it('enforces the size limit from the declared length and from the bytes received', async () => {
  const cancel = vi.fn()
  const declared = new Response(new ReadableStream({ cancel }), { headers: { 'content-length': '11' } })
  const { images: announced } = await store(async () => declared, 10)
  await expect(announced.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE' })
  expect(cancel).toHaveBeenCalledOnce()
  const { images: streamed } = await store(async () => served(Buffer.concat([JPEG, Buffer.alloc(6)])), 10)
  await expect(streamed.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE' })
  const { images: exact } = await store(async () => served(Buffer.concat([JPEG, Buffer.alloc(5)])), 10)
  await expect(exact.save(id, image, page, signal())).resolves.toBeUndefined()
})

it('follows a bounded redirect chain and checks every destination', async () => {
  const redirect = (location: string | null, status = 302) => new Response(null, { status, headers: location === null ? {} : { location } })
  const addresses = vi.fn<ImageNetwork['addresses']>(async hostname => [hostname === 'internal.example.com' ? '10.1.2.3' : '93.184.216.34'])
  const followed = vi.fn<ImageNetwork['request']>()
    .mockResolvedValueOnce(redirect('/moved.jpg', 301)).mockResolvedValueOnce(served(JPEG))
  const { images } = await store(followed, 1000, addresses)
  await images.save(id, image, page, signal())
  expect(followed.mock.calls.map(call => call[0])).toEqual([image, 'https://cdn.example.com/moved.jpg'])

  const blocked = await store(async () => redirect('https://internal.example.com/a.jpg'), 1000, addresses)
  await expect(blocked.images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_ADDRESS_BLOCKED' })
  const looping = await store(async () => redirect('https://cdn.example.com/next.jpg'))
  await expect(looping.images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_DOWNLOAD_FAILED' })
  for (const location of [null, 'http://cdn.example.com/plain.jpg']) {
    const unusable = await store(async () => redirect(location))
    await expect(unusable.images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_DOWNLOAD_FAILED' })
  }
})

it.each(['127.0.0.1', '10.0.0.8', '100.64.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'])('refuses an address resolving to %s without sending a request', async (address) => {
  const request = vi.fn<ImageNetwork['request']>(async () => served(JPEG))
  const { images } = await store(request, 1000, async () => ['93.184.216.34', address])
  await expect(images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_ADDRESS_BLOCKED' })
  expect(request).not.toHaveBeenCalled()
})

it('keeps fake-IP proxy addresses reachable', async () => {
  const { images } = await store(async () => served(JPEG), 1000, async () => ['198.18.0.20'])
  await expect(images.save(id, image, page, signal())).resolves.toBeUndefined()
})

it('reports server rejections and network failures as download failures, then retries', async () => {
  const cancel = vi.fn()
  const request = vi.fn<ImageNetwork['request']>()
    .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 403 }))
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockResolvedValueOnce(served(JPEG))
  const { images } = await store(request)
  await expect(images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'IMAGE_DOWNLOAD_FAILED' })
  expect(cancel).toHaveBeenCalledOnce()
  const failure: unknown = await images.save(id, image, page, signal()).catch((error: unknown) => error)
  expect(failure).toMatchObject({ code: 'IMAGE_DOWNLOAD_FAILED' })
  expect((failure as Error).cause).toBeInstanceOf(TypeError)
  await images.save(id, image, page, signal())
  expect(await images.missing(id, [image])).toEqual([])
})

it('leaves local write failures unwrapped and keeps no partial file', async () => {
  const { root, images } = await store(async () => served(JPEG))
  await writeFile(join(root, id), 'not a directory')
  await expect(images.save(id, image, page, signal())).rejects.toMatchObject({ code: 'ENOTDIR' })
})

it('removes every file of an article and reports reading a removed image', async () => {
  const { root, images } = await store(async () => served(JPEG))
  await images.save(id, image, page, signal())
  await images.remove([id])
  await expect(readdir(root)).resolves.toEqual([])
  await expect(images.read(id, image)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await images.remove([id])
})

it('resolves host addresses through the system resolver', async () => {
  await expect(hostNetwork.addresses('127.0.0.1')).resolves.toEqual(['127.0.0.1'])
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(served(JPEG))
  onTestFinished(() => { request.mockRestore() })
  await expect(hostNetwork.request(image, {})).resolves.toBeInstanceOf(Response)
  expect(request).toHaveBeenCalledWith(image, {})
})
