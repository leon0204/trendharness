/** Validated local video and copy shared by the CLI and publishing tools. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'

/** Validated publishing-draft identifier carried in tool requests and durable records. */
export type PublishDraftId = Branded<'PublishDraftId'>
/** Brand a UUID after parser validation.
 * @param value UUID admitted by the draft parser.
 * @returns The same identifier with its publishing-draft type.
 */
export const PublishDraftId = brandString<PublishDraftId>

/** Expected stopping conditions; none authorizes a publish attempt. */
export class PublishingError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'BROWSER_UNAVAILABLE' | 'BUSY' | 'LOGIN_REQUIRED' | 'VERIFICATION_REQUIRED' | 'PAGE_CHANGED' | 'UPLOAD_FAILED' | 'TIMEOUT' | 'AI_DECLARATION_MISSING' | 'READBACK_FAILED' | 'DRAFT_CHANGED' | 'COVER_UNAVAILABLE' | 'PAGE_REPORTED_ERROR', message: string) {
    super(message)
    this.name = 'PublishingError'
  }
}

/** Limits observed on Douyin's title and description inputs; hashtags count towards the description. */
export const copySchema = z.object({
  video: z.string().trim().min(1).refine(isAbsolute, '视频路径必须是绝对路径'),
  title: z.string().trim().min(1).max(30).refine(v => !/[\r\n]/.test(v), '标题不能换行'),
  caption: z.string().trim().min(1).max(1000),
  tags: z.array(z.string().trim().min(1).refine(v => !/[\s#＃,，]/.test(v), '标签不含井号、空白或逗号')).min(1),
}).strict().superRefine((value, ctx) => {
  if (descriptionOf(value).length > 1000) ctx.addIssue({ code: 'custom', message: '简介与标签合计不能超过 1000 字', path: ['caption'] })
  if (new Set(value.tags).size !== value.tags.length) ctx.addIssue({ code: 'custom', message: '标签不能重复', path: ['tags'] })
})
/** Copy is generated before browser automation, never inside it. */
export type PublishCopy = z.infer<typeof copySchema>

/** Produce the exact caption text entered into the page.
 * @param copy Prepared description and individual hashtags.
 * @returns Caption followed by hashtags on a separate line.
 */
export function descriptionOf(copy: Pick<PublishCopy, 'caption' | 'tags'>): string {
  return `${copy.caption}\n${copy.tags.map(tag => `#${tag}`).join(' ')}`
}

/** Reject missing, non-MP4 and unreadable inputs before starting a browser.
 * @param input CLI or model-produced fields.
 * @param signal Cancels local file hashing.
 * @returns Normalized copy with a digest binding it to these exact video bytes.
 */
export async function validateCopy(input: unknown, signal: AbortSignal): Promise<{ copy: PublishCopy; sha256: string }> {
  const parsed = copySchema.safeParse(input)
  if (!parsed.success) throw new PublishingError('INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '))
  const copy = parsed.data
  signal.throwIfAborted()
  try {
    copy.video = await realpath(copy.video)
    const info = await stat(copy.video)
    if (!info.isFile() || info.size < 12 || extname(copy.video).toLowerCase() !== '.mp4') throw new PublishingError('INVALID_INPUT', '视频必须是非空 MP4 文件。')
    const file = await open(copy.video, 'r')
    try {
      const bytes = Buffer.alloc(12)
      await file.read(bytes, 0, 12, 0)
      if (bytes.toString('ascii', 4, 8) !== 'ftyp') throw new PublishingError('INVALID_INPUT', '文件不是可识别的 MP4。')
    } finally { await file.close() }
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(copy.video, { signal })) {
      // Node's unencoded stream iterator types each chunk as any; admit only binary chunks.
      if (!Buffer.isBuffer(chunk)) throw new Error('Expected MP4 bytes from the file stream')
      hash.update(chunk)
    }
    return { copy, sha256: hash.digest('hex') }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof PublishingError) throw error
    throw new PublishingError('INVALID_INPUT', '视频文件不存在或无法读取，请检查绝对路径和权限。')
  }
}
