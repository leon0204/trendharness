/** Anonymous, bounded source-image transfer; CLI upload owns inspection and first-party storage. */
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { PavoMediaError, type PavoConfig } from './media.ts'

/** Download a source image into the caller-owned private directory without following redirects.
 * @param input Public source URL; only configured HTTPS hosts are accepted.
 * @param directory Private temporary directory removed by the caller on every outcome.
 * @param index Ordered reference number used for the generated filename.
 * @param policy Deployment limits; absence rejects before network access.
 * @param signal Cancels connection and body consumption.
 * @returns Complete local image path; download failures prevent Agent submission.
 */
export async function downloadReference(input: string, directory: string, index: number,
  policy: PavoConfig['referenceDownload'], signal: AbortSignal): Promise<string> {
  const url = new URL(input)
  if (!policy || url.protocol !== 'https:' || url.username || url.password || url.hash
    || url.port && url.port !== '443' || !policy.allowedHosts.includes(url.hostname)) {
    throw new PavoMediaError('PAVO_IMAGE_SOURCE', '图片来源未获准下载；请在 Pavo 素材下载配置中添加来源域名，或改用本地图片。尚未提交视频生成。')
  }
  using limit = deadline(signal, policy.timeoutMs, 'PAVO_IMAGE_DOWNLOAD_TIMEOUT')
  try {
    const response = await fetch(url, { signal: limit.signal, redirect: 'manual', credentials: 'omit' })
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : undefined
    if (!response.ok || !extension || !response.body || Number(response.headers.get('content-length')) > policy.maxBytes) {
      await response.body?.cancel()
      throw new PavoMediaError('PAVO_IMAGE_DOWNLOAD', '来源图片无法下载、格式不支持或超过大小上限；请更换图片。尚未提交视频生成。')
    }
    const file = join(directory, `source-image-${index + 1}.${extension}`)
    const handle = await open(file, 'wx', 0o600)
    let bytes = 0
    try {
      for await (const chunk of response.body) {
        limit.signal.throwIfAborted()
        bytes += chunk.byteLength
        if (bytes > policy.maxBytes) throw new PavoMediaError('PAVO_IMAGE_SIZE', '来源图片超过下载大小上限；尚未提交视频生成。')
        await handle.writeFile(chunk)
      }
    } finally { await handle.close() }
    if (!bytes) throw new PavoMediaError('PAVO_IMAGE_EMPTY', '来源图片为空；尚未提交视频生成。')
    return file
  } catch (error) {
    if (error instanceof PavoMediaError) throw error
    throw new PavoMediaError('PAVO_IMAGE_DOWNLOAD', '来源图片下载失败或超时；请检查图片地址后重试。尚未提交视频生成。', { cause: error })
  }
}
