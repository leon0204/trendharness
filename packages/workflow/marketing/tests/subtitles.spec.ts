/** Saved plans supply caption text without a second model transcription. */
import { expect, it } from 'vitest'
import { resolvePlan } from '../src/plan.ts'
import { resolveMarketingSubtitles } from '../src/subtitles.ts'
import { directedBrief, quality } from './creative-fixture.ts'
import type { MarketingJob } from '../src/storage.ts'

const plan = resolvePlan(directedBrief, {
  defaultDurationSeconds: 30, minShotSeconds: 2, maxShotSeconds: 8, maxSpeechCharsPerSecond: 5, quality,
}, 'explicit')
const job: MarketingJob = { operationId: 'test', canvasId: 'canvas_test', providerIdentity: 'test', accountId: 'test', prompt: 'test',
  receipt: { state: 'generated', generated: true, outputs: [{ url: 'https://media.example/one.mp4', mimeType: 'video/mp4' }] } }

it('uses exact saved narration across picture cuts and never mutates the plan', () => {
  const saved = structuredClone(plan)
  const resolved = resolveMarketingSubtitles(plan, job)
  expect(resolved.videoUrl).toBe(job.receipt.outputs[0]!.url)
  expect(resolved.cues).toEqual(directedBrief.creative!.narration)
  expect(plan).toEqual(saved)
})

it('requires a choice for multiple outputs and rejects another job video', () => {
  const two = { ...job, receipt: { ...job.receipt, outputs: [...job.receipt.outputs, { url: 'https://media.example/two.mp4', mimeType: 'video/mp4' }] } }
  expect(resolveMarketingSubtitles(plan, two).videoUrl).toBeUndefined()
  expect(resolveMarketingSubtitles(plan, two, 'https://media.example/two.mp4').videoUrl).toContain('two.mp4')
  expect(() => resolveMarketingSubtitles(plan, job, 'https://other.example/video.mp4')).toThrow(/不属于/)
  expect(() => resolveMarketingSubtitles(plan, undefined)).toThrow(/取得已生成/)
})
