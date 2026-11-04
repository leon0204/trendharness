/** Publishing copy preparation and a deterministic, manual-finalization browser adapter. */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, open } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { z } from 'zod'
import { copySchema, validateCopy, PublishingError, PublishDraftId } from './input.ts'
import { runPublishing } from './douyin.ts'
import type { BrowserConfig } from './browser.ts'
import { publishingPrompt } from './prompt.ts'

/** Cordis plugin identity. */
export const name = 'publishing'
/** Tools and their logged publishing instructions share one plugin lifetime. */
export const inject = ['tools', 'systemPrompt']
/** Local Chromium paths and explicit automation budgets. */
export interface Config extends BrowserConfig {}
/** No credentials or model providers belong in browser configuration. */
export const Config: s<Config> = s.object({
  stateRoot: s.string().required(), executablePath: s.string().required(),
  launchTimeoutMs: s.number().min(1000).max(60000).required(),
  stepTimeoutMs: s.number().min(1000).max(60000).required(),
  uploadTimeoutMs: s.number().min(1000).max(1800000).required(),
  pollIntervalMs: s.number().min(100).max(5000).required(),
})

const draftIdSchema = z.uuid().transform(PublishDraftId)
const draftSchema = z.object({ version: z.literal(1), id: draftIdSchema, owner: z.string().min(1).transform(SessionId),
  sourceSummary: z.string().min(1), copy: copySchema, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

/** Register preparation and fill tools. Final publication is deliberately absent.
 * @param ctx Logged tool registry and prompt sections.
 * @param config Dedicated local browser and output paths.
 * @returns Resolution after plugin storage and effect registrations are ready.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (!isAbsolute(config.stateRoot) || !isAbsolute(config.executablePath)) throw new PublishingError('INVALID_INPUT', '发布插件 stateRoot 和 executablePath 必须使用绝对路径。')
  const drafts = join(config.stateRoot, 'drafts')
  await mkdir(drafts, { recursive: true, mode: 0o700 })
  const stopping = new AbortController()
  const pending = new Set<Promise<unknown>>()
  const run = <T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    stopping.signal.throwIfAborted()
    const promise = work(AbortSignal.any([signal, stopping.signal]))
    pending.add(promise)
    void promise.then(() => pending.delete(promise), () => pending.delete(promise))
    return promise
  }
  ctx.effect(() => async () => { stopping.abort(); await Promise.allSettled(pending) })
  ctx.effect(() => ctx.systemPrompt.context({ name: 'publishing:workflow', order: 80, required: true, text: publishingPrompt }))
  const output = { schema: { type: 'string' as const }, render: (_args: object, text: string) => [{ type: 'text' as const, text }] }
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'publish_prepare',
    description: 'Prepare a Douyin draft from this conversation’s final video and grounded facts. Write a short attractive title, natural caption and relevant tags yourself before calling. This saves copy only; it does not open a browser or upload. Use a local MP4 path, never a remote URL. Returns a draft ID for publish_fill; publication remains manual.',
    parameters: {
      video: { type: 'string', required: true, description: 'Absolute path to the exact final MP4 selected by the user.' },
      title: { type: 'string', required: true, description: 'Chinese title, at most 30 characters, grounded in the video.' },
      caption: { type: 'string', required: true, description: 'Natural short description; attribute news sources, separate commentary from facts. Do not invent numbers or claims.' },
      tags: { type: 'array', required: true, items: { type: 'string' }, description: 'Relevant Douyin topics without #, spaces or duplicates; prefer 3–5 existing topics.' },
      source_summary: { type: 'string', required: true, description: 'Grounding from the saved plan, source and final video; not published. State unresolved quality findings.' },
    }, output,
    execute: (args, exec) => run(exec.signal, async (signal) => {
      if (!exec.agent) throw new PublishingError('INVALID_INPUT', '发布草稿需要会话。')
      const sourceSummary = z.string().trim().min(1).max(10000).parse(args.source_summary)
      const validated = await validateCopy({ video: args.video, title: args.title, caption: args.caption, tags: args.tags }, signal)
      const id = PublishDraftId(randomUUID())
      const draft = draftSchema.parse({ version: 1, id, owner: exec.agent.id, sourceSummary, ...validated })
      signal.throwIfAborted()
      await writeFile(join(drafts, `${id}.json`), JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      return JSON.stringify({ state: 'prepared', draftId: id, ...validated, aiDeclaration: '内容由AI生成', cover: 'first-ai-recommended', finalAction: 'manual_publish_only' })
    }),
    presentCall: args => ({ card: 'generic', title: '准备抖音发布文案', rawInput: args }),
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'publish_fill',
    description: 'Upload and fill one previously prepared Douyin draft in the dedicated Chromium browser. Selects the first AI-recommended cover and AI content declaration, verifies fields, saves screenshots and stops before Publish. No model is called by browser automation. Login/captcha/missing fields stop with an error; never bypass them. A repeated call returns the recorded attempt and never uploads again.',
    parameters: { draft_id: { type: 'string', required: true, description: 'ID returned by publish_prepare in this conversation.' } }, output,
    execute: (args, exec) => run(exec.signal, async (signal) => {
      const id = draftIdSchema.parse(args.draft_id)
      const draft = draftSchema.parse(JSON.parse(await readFile(join(drafts, `${id}.json`), 'utf8')))
      if (!exec.agent || draft.owner !== exec.agent.id) throw new PublishingError('INVALID_INPUT', '该草稿不属于当前会话。')
      const validated = await validateCopy(draft.copy, signal)
      if (validated.sha256 !== draft.sha256) throw new PublishingError('DRAFT_CHANGED', '视频文件已变化，请重新准备发布草稿。')
      const receipt = join(drafts, `${id}.attempt.json`)
      try {
        const file = await open(receipt, 'wx', 0o600)
        try { await file.writeFile(JSON.stringify({ state: 'started', message: '本次填写已登记；中断后先检查专用浏览器，不能当作已填好或自动重传。' })) }
        finally { await file.close() }
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return await readFile(receipt, 'utf8')
        throw error
      }
      const result = await runPublishing(draft.copy, config, signal)
      await writeFile(receipt, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
      return JSON.stringify(result)
    }),
    presentCall: args => ({ card: 'generic', title: '填写抖音草稿，等待手动发布', rawInput: args }),
  })))
}
