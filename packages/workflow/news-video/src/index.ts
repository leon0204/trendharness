/** News-image editing workflow, separate from recurring-character drama. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-media-pavo'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-media-postprocess'
import type {} from '@deepseek-ai/dsh-news-collector'
import { newsVideoDomain, NewsVideoRuntime } from './runtime.ts'
import { NewsVideoError, settingsSchema, type NewsVideoSettings } from './plan.ts'
import { installTools } from './tools.ts'
import { workflowPrompt } from './prompt.ts'
import { readPresenter } from './director.ts'
import type { CompletionConfig } from './completion.ts'

/** Cordis plugin identity. */
export const name = 'news-video'
/** Workflow operations drain before injected services unload. */
export const inject = ['tools', 'agents', 'systemPrompt', 'storageDomain', 'userQuestions', 'pavoMedia', 'web']
/** Explicit production targets, review policy and image discovery budgets. */
export interface Config {
  /** When supplied, generation and resume wait for output and inspect it before delivery; omission keeps receipt-only behavior. */
  completion?: CompletionConfig
  /** Editorial duration and output targets captured with each saved plan. */
  settings: Omit<NewsVideoSettings, 'sceneCount' | 'requireCover'> & {
    /** Required number of scenes; omission retains the legacy variable scene count. */
    sceneCount?: number
    /** Require a cover and scene visuals; presenter selection is independent. */
    requireCover?: boolean
  }
  /** Live review policy for generation and explicit retries; open reviews still require an answer. */
  requireConfirmation: Volatile<boolean>
  /** Tools available to new top-level news editing Agents. */
  allowedTools: string[]
  /** Maximum supplied and discovered source pages per image lookup, and separately the maximum retained articles. */
  maxImagePages: number
  /** Maximum image candidates retained from each fetched page. */
  maxImagesPerPage: number
  /** Deadline for each search or source-page retrieval. */
  imageFetchTimeoutMs: number
}
/** Tunable news timing and bounded source discovery. */
export const Config = z.object({
  completion: z.union([z.const(undefined), z.object({
    waitTimeoutMs: z.number().step(1).min(1000).max(1800000).required(),
    pollIntervalMs: z.number().step(1).min(1000).max(60000).required(),
    maxVideos: z.number().step(1).min(1).max(10).required(),
    frameCount: z.number().step(1).min(3).max(12).required(),
    frameMaxWidth: z.number().step(1).min(320).max(1920).required(),
    durationToleranceSeconds: z.number().min(0).max(5).required(),
  })]),
  settings: z.object({
    defaultDurationSeconds: z.number().step(1).min(1).required(), minDurationSeconds: z.number().step(1).min(1).required(),
    maxDurationSeconds: z.number().step(1).min(1).required(), maxSpeechCharsPerSecond: z.number().min(1).required(),
    videoResolution: z.union(['hd', 'fhd', 'uhd']).required(),
    videoModelPreference: z.string().min(1),
    sceneCount: z.number().step(1).min(3).max(10), requireCover: z.boolean(),
    director: z.union([z.const(undefined), z.object({
      presenterReferenceFile: z.string().min(1).required(), presenterDescription: z.string().min(1).required(),
      posterEnterRatio: z.number().min(0).max(1).required(), posterFullRatio: z.number().min(0).max(1).required(),
      posterReturnRatio: z.number().min(0).max(1).required(), presenterFullRatio: z.number().min(0).max(1).required(),
      posterAreaRatio: z.number().min(0).max(1).required(), endingHoldSeconds: z.number().min(0).required(),
      coverHoldSeconds: z.number().min(0).required(), minImageHoldSeconds: z.number().min(0).required(),
      imagesPerCard: z.number().step(1).min(1).max(2).required(),
    })]),
  }).required(),
  requireConfirmation: z.boolean().required().volatile(), allowedTools: z.array(z.string().min(1)).min(1).required(),
  maxImagePages: z.number().step(1).min(1).max(10).required(), maxImagesPerPage: z.number().step(1).min(1).max(40).required(),
  imageFetchTimeoutMs: z.number().step(1).min(1000).max(60000).required(),
})

/** Register durable planning, image discovery and reviewed production.
 * @param ctx Required services and plugin lifetime.
 * @param config Editorial settings and retrieval budgets.
 * @returns Resolution after storage and tool registration complete.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const settings = settingsSchema.parse(config.settings)
  if (settings.director) await readPresenter(settings.director.presenterReferenceFile)
  await ctx.effect(async () => {
    const domain = await ctx.storageDomain.open(newsVideoDomain)
    const runtime = new NewsVideoRuntime(domain, ctx.pavoMedia, ctx.pavoMedia.identity, settings, (id, signal) => {
      const media = ctx.get('mediaPostprocess')
      if (!media) throw new NewsVideoError('MUSIC_UNAVAILABLE', '计划已选音乐，请启用媒体后处理插件以读取音乐附件。')
      return media.musicFile(id, signal)
    })
    const stopping = new AbortController()
    const pending = new Set<Promise<unknown>>()
    const run = <T>(signal: AbortSignal, work: (combined: AbortSignal) => Promise<T>): Promise<T> => {
      stopping.signal.throwIfAborted()
      const promise = Promise.resolve().then(() => work(AbortSignal.any([signal, stopping.signal])))
      pending.add(promise)
      void promise.then(() => pending.delete(promise), () => pending.delete(promise))
      return promise
    }
    const dispose = async () => {
      stopping.abort(new Error('News video plugin stopped'))
      await Promise.allSettled(pending)
      await runtime.dispose()
      await domain.close()
    }
    try {
      installTools(ctx, runtime, { settings, requireConfirmation: config.requireConfirmation, allowedTools: config.allowedTools,
        ...config.completion === undefined ? {} : { completion: config.completion },
        maxImagePages: config.maxImagePages, maxImagesPerPage: config.maxImagesPerPage,
        imageFetchTimeoutMs: config.imageFetchTimeoutMs }, run)
      ctx.on('agent/created', ({ agent }) => {
        if (agent.session.header.parentSession !== undefined) return
        agent.ctx.effect(() => agent.ctx.tools.restrict({ allow: config.allowedTools }))
        agent.ctx.effect(() => agent.ctx.systemPrompt.section({ name: 'news-video:workflow', order: 0, complete: true, text: workflowPrompt }))
      })
    } catch (error) { await dispose(); throw error }
    return dispose
  })
}
