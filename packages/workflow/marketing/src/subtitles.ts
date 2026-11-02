/** Adapt a conversation-owned marketing plan and receipt into generic subtitle inputs. */
import type { SubtitleCue } from '@deepseek-ai/dsh-media-postprocess'
import type { MarketingPlan } from './plan.ts'
import type { MarketingJob } from './storage.ts'
import { MarketingError } from './media.ts'

/** Resolve exact saved narration and a selected returned video without inferring audio synchronization.
 * @param plan Saved plan owned by the current conversation.
 * @param job Its current media receipt.
 * @param selectedUrl Explicit choice when the provider returned several video files.
 * @returns Captions and video candidates; a missing URL requires a user choice before rendering.
 */
export function resolveMarketingSubtitles(plan: MarketingPlan, job: MarketingJob | undefined, selectedUrl?: string): {
  cues: SubtitleCue[]
  candidates: string[]
  videoUrl: string | undefined
} {
  if (!job || job.receipt.state !== 'generated') throw new MarketingError('VIDEO_NOT_READY', '请先恢复查询，取得已生成的视频后再烧字幕；不会重新提交生视频。')
  const candidates = [...new Set(job.receipt.outputs.filter(output => output.mimeType.startsWith('video/')).map(output => output.url))]
  if (candidates.length === 0) throw new MarketingError('VIDEO_NOT_FOUND', '当前任务没有视频输出，请先取得成片地址。')
  if (selectedUrl !== undefined && !candidates.includes(selectedUrl)) throw new MarketingError('VIDEO_NOT_IN_JOB', '所选视频不属于此计划；请使用本次任务返回的视频地址。')
  const cues = plan.version === 2
    ? plan.creative.narration.map(cue => ({ startSeconds: cue.startSeconds, endSeconds: cue.endSeconds, text: cue.text }))
    : plan.shots.filter(shot => shot.dialogue.trim()).map(shot => ({
      startSeconds: shot.startSeconds, endSeconds: shot.startSeconds + shot.durationSeconds, text: shot.dialogue,
    }))
  if (cues.length === 0) throw new MarketingError('NO_SUBTITLE_TEXT', '此计划没有口播文案；请提供字幕内容和时间轴。')
  return { cues, candidates, videoUrl: selectedUrl ?? (candidates.length === 1 ? candidates[0] : undefined) }
}
