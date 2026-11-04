/** Shared Pavo canvas transport; workflows own plans, consent and durable operation records. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { isAbsolute } from 'node:path'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-fs'
import { PavoMediaProvider } from './provider.ts'
import type { PavoConfig, PavoMediaService } from './media.ts'
export { PavoMediaProvider } from './provider.ts'
export { PavoMediaError } from './media.ts'
export { nativeAudioDirection } from './audio-direction.ts'
export { mediaReview, mediaAnswersSchema, mediaReplySchema, resolveMediaReply } from './review.ts'
export type { MediaReply, MediaAnswers, MediaReviewId, MediaConversationId } from './review.ts'
export type { MediaOperationId, MediaCanvasId, MediaReceipt, MediaSubmission, MediaContinuation, MediaProvider, PavoConfig, PavoMediaService } from './media.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Canvas transport; the injecting workflow owns review and dispatch persistence. */
    pavoMedia: PavoMediaService
  }
}

/** Cordis plugin identity. */
export const name = 'media-pavo'
/** Consumers drain their waits before these providers are released. */
export const inject = ['subprocess', 'fs']
/** Deployment values are explicit; credentials remain in the CLI store. */
export interface Config extends PavoConfig {}
/** Validated CLI and endpoint settings. */
export const Config: z<Config> = z.object({
  executable: z.string().min(1).required(), cwd: z.string().min(1).required(),
  environment: z.union(['test', 'testcn', 'dev']).required(), apiUrl: z.string().min(1).required(), webUrl: z.string().min(1).required(),
  projectWebUrl: z.string().min(1), home: z.string().min(1),
  waitSeconds: z.number().step(1).min(1).max(60).required(),
  timeoutMs: z.number().step(1).min(1000).max(120000).required(),
  graceMs: z.number().step(1).min(1).max(10000).required(),
  maxOutputBytes: z.number().step(1).min(1024).max(16777216).required(),
  maxReferenceImages: z.number().step(1).min(1).max(100).default(10),
  referenceDownload: z.union([z.const(null), z.object({
    allowedHosts: z.array(z.string().min(1)).required(),
    maxBytes: z.number().step(1).min(1).max(52428800).required(),
    timeoutMs: z.number().step(1).min(1000).max(120000).required(),
  })]).default(null),
})

/** Provide one canvas transport without opening an account or starting generation.
 * @param ctx Plugin lifecycle and injected process capabilities.
 * @param config Explicit endpoint and bounded wait settings.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.home !== undefined && !isAbsolute(config.home)) throw new Error('Pavo home must be an absolute path')
  if (config.timeoutMs <= config.waitSeconds * 1000) throw new Error('Pavo process timeout must exceed its remote wait budget')
  const origins = [config.apiUrl, config.webUrl, ...config.projectWebUrl === undefined ? [] : [config.projectWebUrl]]
  for (const value of origins) {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) throw new Error('Pavo origins must not include credentials, query strings or fragments')
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Pavo origins require HTTPS or loopback HTTP')
  }
  if (config.projectWebUrl !== undefined && new URL(config.projectWebUrl).pathname !== '/') throw new Error('Pavo projectWebUrl must be a page origin without a path')
  ctx.effect(() => ctx.provide('pavoMedia', new PavoMediaProvider(ctx.subprocess, config, ctx.fs)))
}
