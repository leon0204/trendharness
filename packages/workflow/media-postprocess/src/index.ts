/** Reusable local video postprocessing service and model-facing subtitle tool. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as validation } from 'zod'
import { isAbsolute } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { cueSchema, MediaPostprocessError } from './subtitles.ts'
import { MediaPostprocessRuntime } from './runtime.ts'
import { MediaMusic } from './music.ts'
import { installMusicTool } from './music-tools.ts'
import type { MediaPostprocessConfig, SubtitleRequest } from './runtime.ts'

export { MediaMusic } from './music.ts'
export { musicChoiceSchema } from './music-schema.ts'
export type * from './music-types.ts'
export type { SubtitleCue } from './subtitles.ts'
export type { VideoInspection, VideoInspectionRequest } from './inspection.ts'
export { MediaPostprocessRuntime } from './runtime.ts'
export type { MediaPostprocessConfig, SubtitleRequest, SubtitleResult, SubtitleJobId } from './runtime.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Shared local rendering for supplied caption timelines. */
    mediaPostprocess: MediaPostprocessRuntime
  }
}

/** Cordis plugin identity. */
export const name = 'media-postprocess'
/** Rendering runs through the configured filesystem and subprocess providers. */
export const inject = ['tools', 'fs', 'subprocess', 'workingDirectory']
/** All encoding, layout and resource limits are deployment-configurable. */
export const Config: z<MediaPostprocessConfig> = z.object({
  music: z.union([z.const(null), z.object({
    maxBytes: z.number().step(1).min(1).max(52428800).required(), maxTracks: z.number().step(1).min(1).max(500).required(),
    maxDurationSeconds: z.number().min(1).max(3600).required(), defaultGainDb: z.number().min(-40).max(-6).required(),
    fadeSeconds: z.number().min(0).max(5).required(),
  })]).default(null),
  outputRoot: z.string().required(), ffmpeg: z.string().required(), ffprobe: z.string().required(),
  allowedDownloadHosts: z.array(z.string()).required(),
  maxVideoBytes: z.number().step(1).min(1).required(), maxDurationSeconds: z.number().min(1).required(),
  timeoutMs: z.number().step(1).min(1000).required(), graceMs: z.number().step(1).min(1).required(),
  maxOutputBytes: z.number().step(1).min(1024).required(),
  fontName: z.string().required(), fontSizeRatio: z.number().min(0.02).max(0.1).required(),
  bottomMarginRatio: z.number().min(0.02).max(0.4).required(),
  maxCharsPerLine: z.number().step(1).min(4).max(40).required(), maxLines: z.number().step(1).min(1).max(3).required(),
  crf: z.number().step(1).min(0).max(30).required(),
  preset: z.union(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow']).required(),
})

/** Register the service and tool; teardown cancels and drains every render before returning.
 * @param ctx Plugin lifetime and required local capabilities.
 * @param config Validated deployment settings.
 */
export function apply(ctx: Context, config: MediaPostprocessConfig): void {
  if (!isAbsolute(config.outputRoot)) throw new Error('media-postprocess outputRoot must be absolute')
  if (!config.fontName.trim() || /[,\r\n]/u.test(config.fontName)) throw new Error('media-postprocess fontName must be a single ASS font family')
  for (const host of config.allowedDownloadHosts) {
    if (new URL(`https://${host}`).host !== host || host.includes(':')) throw new Error('allowedDownloadHosts must contain exact hostnames')
  }
  const runtime = new MediaPostprocessRuntime(ctx.fs, ctx.subprocess, config)
  ctx.effect(() => ctx.provide('mediaPostprocess', runtime))
  ctx.effect(() => () => runtime.dispose())
  if (config.music) {
    ctx.plugin(MediaMusic, config.music)
    ctx.inject(['mediaMusic'], installMusicTool)
  }
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'video_subtitles',
    description: 'Burn supplied timed captions into a new video using local FFmpeg, without generating video or modifying the original. Use when the user asks to add subtitles. Supply one authorized video_file or downloadable video_url, plus exact cues from an existing plan or the user. Do not invent timestamps or claim audio alignment was verified. For a saved marketing plan use marketing_media action=subtitles to retrieve its exact narration automatically. Positive offset_seconds delays all captions. Returns MP4, SRT, ASS and a manifest; use present to deliver the video and SRT. This tool does not perform speech recognition or improve source resolution.',
    parameters: {
      video_file: { type: 'string', description: 'Authorized local video path; relative to this conversation working directory.' },
      video_url: { type: 'string', description: 'Exact HTTPS video URL from a user or generation result. Must match a configured material host.' },
      cues: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        startSeconds: { type: 'number', required: true }, endSeconds: { type: 'number', required: true }, text: { type: 'string', required: true },
      } }, description: 'Exact caption text and seconds on the finished timeline. Ordered, non-overlapping, within video duration.' },
      offset_seconds: { type: 'number', description: 'Optional uniform time adjustment; default zero.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        state: { type: 'string', const: 'completed', required: true }, jobId: { type: 'string', required: true },
        videoFile: { type: 'string', required: true }, subtitleFile: { type: 'string', required: true },
        assFile: { type: 'string', required: true }, manifestFile: { type: 'string', required: true },
        width: { type: 'number', required: true }, height: { type: 'number', required: true }, durationSeconds: { type: 'number', required: true },
        hasAudio: { type: 'boolean', required: true }, audioSyncVerified: { type: 'boolean', const: false, required: true },
        timing: { type: 'string', const: 'provided-timeline', required: true },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new MediaPostprocessError('NO_SESSION', '请在对话中执行字幕处理。')
      if (Boolean(args.video_file) === Boolean(args.video_url)) throw new MediaPostprocessError('MEDIA_INPUT', '请提供一个视频文件或视频地址。')
      const source: SubtitleRequest['source'] | undefined = args.video_url ? { kind: 'url', url: args.video_url }
        : args.video_file ? { kind: 'file', path: args.video_file } : undefined
      if (!source) throw new MediaPostprocessError('MEDIA_INPUT', '请提供一个视频文件或视频地址。')
      const cues = validation.array(cueSchema).min(1).max(500).parse(args.cues)
      const offsetSeconds = validation.number().min(-3600).max(3600).parse(args.offset_seconds ?? 0)
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      return runtime.render(exec.agent.id, cwd, {
        source,
        cues, offsetSeconds, sourceReference: 'supplied-captions',
      }, exec.signal)
    },
  })))
}
