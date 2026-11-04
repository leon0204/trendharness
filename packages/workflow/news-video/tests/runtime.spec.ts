/** Durable dispatch behavior under declined reviews, revisions, restart and transport failures. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MediaCanvasId, MediaOperationId, MediaProvider, MediaReceipt, MediaSubmission, MediaReply, MediaContinuation, MediaReviewId, PavoMediaService } from '@deepseek-ai/dsh-media-pavo'
import { expect, it, onTestFinished, vi } from 'vitest'
import { newsVideoDomain, NewsVideoRuntime, canRetry } from '../src/runtime.ts'
import { musicChoiceSchema } from '@deepseek-ai/dsh-media-postprocess'
import { productionPrompt } from '../src/plan.ts'
import { directorBrief, directorSettings, articleImages, brief, settings, images } from './fixture.ts'

const owner = SessionId('news-video-test')
const signal = () => new AbortController().signal
const approve = async () => {}
const running: MediaReceipt = { state: 'running', generated: false, outputs: [] }
const reviewId = brandString<MediaReviewId>('evt_current')
const answers = [{ questionKey: 'how_to_continue', optionId: 'segment_and_compose' }]
const needsInput: MediaReceipt = { state: 'needs_input', generated: false, outputs: [], conversationId: '333',
  review: { event_id: reviewId, data: { review_type: 'canvas_feedback', details: { review_id: 'business-id', questions: [{
    key: 'how_to_continue', kind: 'single_choice', required: true, label: '选择制作方式',
    options: [{ value: 'segment_and_compose', label: '分段生成＋合成' }],
  }] } } } }
async function fixture(configuredSeries = settings, initialImages = images) {
  const directory = await mkdtemp(join(tmpdir(), 'news-video-test-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const provider = {
    modelSelection: 'agent' as const,
    preflight: vi.fn(async () => 'account-one'),
    createCanvas: vi.fn(async () => ({ canvasId: brandString<MediaCanvasId>('canvas_drama'), projectUrl: 'https://example.com/canvas/123' })),
    submit: vi.fn(async (_input: MediaSubmission, _signal: AbortSignal): Promise<MediaReceipt> => running),
    reply: vi.fn(async (_input: MediaReply, _signal: AbortSignal): Promise<MediaReceipt> => running),
    continue: vi.fn(async (_input: MediaContinuation, _signal: AbortSignal): Promise<MediaReceipt> => running),
    resume: vi.fn(async (_id: MediaOperationId, _signal: AbortSignal): Promise<MediaReceipt> => ({
      state: 'generated', generated: true, outputs: [{ url: 'https://example.com/video.mp4', mimeType: 'video/mp4' }],
    })),
  } satisfies MediaProvider & Pick<PavoMediaService, 'reply' | 'continue'>
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: directory })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  let domain = await ctx.storageDomain.open(newsVideoDomain)
  const musicFile = vi.fn(async () => '/library/rap.mp3')
  let runtime = new NewsVideoRuntime(domain, provider, 'test-provider', configuredSeries, musicFile)
  onTestFinished(async () => { await runtime.dispose(); await domain.close() })
  await runtime.rememberImages(owner, initialImages)
  return { provider, musicFile, get runtime() { return runtime }, async reopen(identity = 'test-provider') {
    await runtime.dispose(); await domain.close(); domain = await ctx.storageDomain.open(newsVideoDomain)
    runtime = new NewsVideoRuntime(domain, provider, identity, configuredSeries, musicFile)
  } }
}

it('persists the reviewed prompt before dispatch and recovers after restart without another submission', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockImplementation(async (input) => {
    expect(h.runtime.status(owner, plan.id)?.operationId).toBe(input.operationId)
    expect(input.prompt).toBe(productionPrompt(plan))
    expect(input.referenceFiles).toEqual([])
    expect(input.referenceUrls).toEqual(images.map(image => image.url))
    return running
  })
  const first = await h.runtime.generate(owner, plan.id, signal(), approve)
  await h.reopen()
  expect(h.runtime.plan(owner, plan.id)).toEqual(plan)
  expect((await h.runtime.generate(owner, plan.id, signal(), approve)).operationId).toBe(first.operationId)
  const result = await h.runtime.resume(owner, plan.id, signal())
  expect(result.receipt).toMatchObject({ state: 'generated', projectUrl: 'https://example.com/canvas/123' })
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
  expect(h.provider.resume).toHaveBeenCalledWith(first.operationId, expect.any(AbortSignal))
  expect(() => h.runtime.plan(SessionId('another'), plan.id)).toThrow(/当前会话/)
})

it('reserves a reply before dispatch and recovers its separate operation after a disconnect and restart', async () => {
  const h = await fixture()
  h.provider.submit.mockResolvedValue(needsInput)
  const plan = await h.runtime.prepare(owner, brief)
  const original = await h.runtime.generate(owner, plan.id, signal(), approve)
  h.provider.reply.mockImplementation(async (input) => {
    expect(h.runtime.status(owner, plan.id)).toMatchObject({ operationId: input.operationId, reply: input,
      receipt: { state: 'unknown', code: 'REPLY_RESERVED' } })
    throw new Error('connection lost after sending')
  })
  const replied = await h.runtime.reply(owner, plan.id, reviewId, answers, signal())
  expect(replied.operationId).not.toBe(original.operationId)
  expect(replied).toMatchObject({ canvasId: original.canvasId, receipt: { state: 'unknown',
    projectUrl: original.receipt.projectUrl }, reply: { reviewId, answers } })
  await h.reopen()
  expect(await h.runtime.reply(owner, plan.id, reviewId, answers, signal())).toEqual(replied)
  expect(await h.runtime.generate(owner, plan.id, signal(), approve)).toEqual(replied)
  expect((await h.runtime.resume(owner, plan.id, signal())).receipt.state).toBe('generated')
  expect(h.provider.resume).toHaveBeenCalledWith(replied.operationId, expect.any(AbortSignal))
  expect(h.provider.reply).toHaveBeenCalledTimes(1)
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
  expect(h.provider.createCanvas).toHaveBeenCalledTimes(1)
  await expect(h.runtime.reply(owner, plan.id, reviewId, [{ questionKey: 'how_to_continue', optionId: 'changed' }], signal()))
    .rejects.toMatchObject({ code: 'REPLY_ALREADY_SUBMITTED' })
})

it('rejects stale answers and changed environments or accounts before reply dispatch', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockResolvedValue(needsInput)
  await h.runtime.generate(owner, plan.id, signal(), approve)
  await expect(h.runtime.reply(owner, plan.id, brandString<MediaReviewId>('business-id'), answers, signal())).rejects.toMatchObject({ code: 'PAVO_REVIEW_STALE' })
  await expect(h.runtime.reply(owner, plan.id, reviewId, [], signal())).rejects.toMatchObject({ code: 'PAVO_REVIEW_ANSWERS' })
  await h.reopen('other-provider')
  await expect(h.runtime.reply(owner, plan.id, reviewId, answers, signal())).rejects.toMatchObject({ code: 'PROVIDER_CHANGED' })
  await h.reopen()
  h.provider.preflight.mockResolvedValue('other-account')
  await expect(h.runtime.reply(owner, plan.id, reviewId, answers, signal())).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(h.provider.reply).not.toHaveBeenCalled()
  expect(h.runtime.status(owner, plan.id)?.receipt.state).toBe('needs_input')
})

it('reserves a follow-up in the same conversation before dispatch and recovers it once after restart', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockResolvedValue({ state: 'planned', generated: false, outputs: [], conversationId: '333', message: 'Turn time limit reached' })
  const original = await h.runtime.generate(owner, plan.id, signal(), approve)
  const prompt = 'Inspect existing tasks first, then continue the confirmed segmented video.'
  h.provider.continue.mockImplementation(async (input) => {
    expect(input.conversationId).toBe('333')
    expect(h.runtime.status(owner, plan.id)).toMatchObject({ operationId: input.operationId,
      continuation: { previousOperationId: original.operationId, prompt }, receipt: { state: 'unknown', code: 'CONTINUATION_RESERVED' } })
    throw new Error('Disconnected after dispatch')
  })
  const next = await h.runtime.continue(owner, plan.id, original.operationId, prompt, signal())
  expect(next).toMatchObject({ canvasId: original.canvasId, receipt: { state: 'unknown', projectUrl: original.receipt.projectUrl } })
  expect(next.operationId).not.toBe(original.operationId)
  await h.reopen()
  expect(await h.runtime.continue(owner, plan.id, original.operationId, prompt, signal())).toEqual(next)
  await expect(h.runtime.continue(owner, plan.id, original.operationId, 'Changed instruction', signal()))
    .rejects.toMatchObject({ code: 'CONTINUATION_ALREADY_SUBMITTED' })
  await h.runtime.resume(owner, plan.id, signal())
  expect(h.provider.resume).toHaveBeenCalledWith(next.operationId, expect.any(AbortSignal))
  expect(h.provider.continue).toHaveBeenCalledTimes(1)
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
  expect(h.provider.createCanvas).toHaveBeenCalledTimes(1)
})

it.each(['running', 'unknown', 'needs_input', 'generated'] as const)('does not start a follow-up for a %s operation', async (state) => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockResolvedValue({ state, generated: state === 'generated', outputs: [], conversationId: '333' })
  const original = await h.runtime.generate(owner, plan.id, signal(), approve)
  await expect(h.runtime.continue(owner, plan.id, original.operationId, 'Continue', signal()))
    .rejects.toMatchObject({ code: 'CONTINUATION_NOT_ALLOWED' })
  expect(h.provider.continue).not.toHaveBeenCalled()
})

it('rejects stale operations, changed accounts and environments before starting a follow-up', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockResolvedValue({ state: 'planned', generated: false, outputs: [], conversationId: '333' })
  const original = await h.runtime.generate(owner, plan.id, signal(), approve)
  await expect(h.runtime.continue(owner, plan.id, brandString<MediaOperationId>('stale'), 'Continue', signal()))
    .rejects.toMatchObject({ code: 'CONTINUATION_NOT_ALLOWED' })
  await h.reopen('other-provider')
  await expect(h.runtime.continue(owner, plan.id, original.operationId, 'Continue', signal())).rejects.toMatchObject({ code: 'PROVIDER_CHANGED' })
  await h.reopen()
  h.provider.preflight.mockResolvedValue('other-account')
  await expect(h.runtime.continue(owner, plan.id, original.operationId, 'Continue', signal())).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(h.provider.continue).not.toHaveBeenCalled()
})

it('retains an unknown outcome and stops recovery under a different environment or account', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockRejectedValue(new Error('Disconnected'))
  expect((await h.runtime.generate(owner, plan.id, signal(), approve)).receipt.state).toBe('unknown')
  const unknown = h.runtime.status(owner, plan.id)!
  await expect(h.runtime.generate(owner, plan.id, signal(), approve, unknown.operationId)).rejects.toMatchObject({ code: 'RETRY_NOT_ALLOWED' })
  await h.reopen('other-provider')
  await expect(h.runtime.resume(owner, plan.id, signal())).rejects.toMatchObject({ code: 'PROVIDER_CHANGED' })
  await h.reopen()
  h.provider.preflight.mockResolvedValue('another-account')
  await expect(h.runtime.resume(owner, plan.id, signal())).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(h.provider.resume).not.toHaveBeenCalled()
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
})

it('retries an explicitly rejected operation only after review, retaining its plan and canvas across restart', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockResolvedValueOnce({ state: 'failed', generated: false, outputs: [], code: '000101' })
  const rejected = await h.runtime.generate(owner, plan.id, signal(), approve)
  expect(canRetry({ ...rejected, receipt: { ...rejected.receipt, requestId: 'server-started-request' } })).toBe(false)
  expect(canRetry({ ...rejected, receipt: { ...rejected.receipt, code: '009999' } })).toBe(false)
  expect(canRetry({ ...rejected, receipt: { ...rejected.receipt, code: 'PAVO_REFERENCE_LIMIT' } })).toBe(true)
  expect(canRetry({ ...rejected, receipt: { ...rejected.receipt, outputs: [{ url: 'https://example.com/clip.mp4', mimeType: 'video/mp4' }] } })).toBe(false)
  await h.reopen()
  expect(await h.runtime.generate(owner, plan.id, signal(), approve)).toEqual(rejected)
  await expect(h.runtime.generate(owner, plan.id, signal(), async () => { throw new Error('Declined') }, rejected.operationId)).rejects.toThrow('Declined')
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
  const retry = await h.runtime.generate(owner, plan.id, signal(), approve, rejected.operationId)
  expect(retry.operationId).not.toBe(rejected.operationId)
  expect(retry.canvasId).toBe(rejected.canvasId)
  expect(retry.prompt).toBe(rejected.prompt)
  expect(h.provider.createCanvas).toHaveBeenCalledTimes(1)
  expect(h.provider.submit).toHaveBeenCalledTimes(2)
  await expect(h.runtime.generate(owner, plan.id, signal(), approve, rejected.operationId)).rejects.toMatchObject({ code: 'RETRY_NOT_ALLOWED' })
  await h.reopen()
  expect(h.runtime.status(owner, plan.id)).toEqual(retry)
})

it('stops declined, cancelled and superseded scripts before any generation submission', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  await expect(h.runtime.generate(owner, plan.id, signal(), async () => { throw new Error('Declined') })).rejects.toThrow('Declined')
  const cancellation = new AbortController()
  await expect(h.runtime.generate(owner, plan.id, cancellation.signal, async () => { cancellation.abort(new Error('Cancelled')) })).rejects.toThrow('Cancelled')
  await expect(h.runtime.generate(owner, plan.id, signal(), async () => { await h.runtime.prepare(owner, { ...brief, title: '新一版' }) })).rejects.toMatchObject({ code: 'STALE_PLAN' })
  await h.reopen()
  await expect(h.runtime.generate(owner, plan.id, signal(), approve)).rejects.toMatchObject({ code: 'STALE_PLAN' })
  expect(h.provider.preflight).not.toHaveBeenCalled()
  expect(h.provider.submit).not.toHaveBeenCalled()
})

it('rejects duplicate concurrent calls and drains an interrupted wait into a recoverable journal', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  const entered = Promise.withResolvers<undefined>()
  h.provider.submit.mockImplementation(async (_input, abort) => {
    entered.resolve(undefined)
    await new Promise<void>((resolve) => { abort.addEventListener('abort', () => { resolve() }, { once: true }) })
    throw abort.reason
  })
  const work = h.runtime.generate(owner, plan.id, signal(), approve)
  await entered.promise
  expect(() => h.runtime.generate(owner, plan.id, signal(), approve)).toThrow(/正在处理/)
  await h.runtime.dispose()
  expect((await work).receipt.state).toBe('unknown')
  await h.reopen()
  expect((await h.runtime.resume(owner, plan.id, signal())).receipt.state).toBe('generated')
})


it('attaches the frozen BGM and stops a missing library file before creating or submitting a project', async () => {
  const h = await fixture()
  const backgroundMusic = musicChoiceSchema.parse({ track: { id: 'music-' + 'a'.repeat(64), name: 'rap.mp3', durationSeconds: 9.7 }, gainDb: -18, fadeSeconds: 1 })
  const plan = await h.runtime.prepare(owner, { ...brief, backgroundMusic })
  h.musicFile.mockRejectedValueOnce(new Error('Music missing'))
  await expect(h.runtime.generate(owner, plan.id, signal(), approve)).rejects.toThrow('Music missing')
  expect(h.provider.createCanvas).not.toHaveBeenCalled()
  expect(h.provider.submit).not.toHaveBeenCalled()
  await h.runtime.generate(owner, plan.id, signal(), approve)
  expect(h.musicFile).toHaveBeenCalledWith(backgroundMusic.track!.id, expect.any(AbortSignal))
  expect(h.provider.submit.mock.calls[0]?.[0]).toMatchObject({ audioFiles: ['/library/rap.mp3'] })
  expect(h.provider.submit.mock.calls[0]?.[0].prompt).toContain('随图片后作为音频附件上传')
  expect(h.provider.submit.mock.calls[0]?.[0].prompt).not.toContain('背景音乐由 Harness 本地混音')
})


it('refuses a replaced presenter before provider calls and leaves no generation reservation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'news-portrait-change-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const portrait = join(directory, 'presenter.jpg')
  await writeFile(portrait, Buffer.from([255, 216, 255, 1]))
  const h = await fixture(
    { ...directorSettings, director: { ...directorSettings.director!, presenterReferenceFile: portrait } }, articleImages)
  const plan = await h.runtime.prepare(owner, directorBrief)
  await writeFile(portrait, Buffer.from([255, 216, 255, 2]))
  await expect(h.runtime.generate(owner, plan.id, signal(), approve)).rejects.toMatchObject({ code: 'PRESENTER_CHANGED' })
  expect(h.provider.preflight).not.toHaveBeenCalled()
  expect(h.provider.createCanvas).not.toHaveBeenCalled()
  expect(h.provider.submit).not.toHaveBeenCalled()
  expect(h.runtime.status(owner, plan.id)).toBeUndefined()
})

it('audits all retained article images in the current conversation before saving the plan', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'news-image-coverage-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const portrait = join(directory, 'presenter.jpg')
  await writeFile(portrait, Buffer.from([255, 216, 255, 1]))
  const h = await fixture(
    { ...directorSettings, director: { ...directorSettings.director!, presenterReferenceFile: portrait } }, articleImages)
  await h.runtime.rememberImages(SessionId('other-conversation'), images)
  const omitted = { ...directorBrief, reportImages: directorBrief.reportImages!.slice(0, 3) }
  await expect(h.runtime.prepare(owner, omitted)).rejects.toMatchObject({ code: 'IMAGE_COVERAGE_REQUIRED' })
  const plan = await h.runtime.prepare(owner, directorBrief)
  expect(plan.images).toEqual(articleImages)
  expect(h.provider.submit).not.toHaveBeenCalled()
})

const completion = { waitTimeoutMs: 1000, pollIntervalMs: 1, maxVideos: 2,
  frameCount: 3, frameMaxWidth: 720, durationToleranceSeconds: 0.75 }
const inspected = { videoUrl: 'https://example.com/video.mp4', status: 'sampled_pass' as const,
  issues: [], limitations: ['Audio was not reviewed'] }

it('waits for one operation, persists quality findings and reuses them after restart', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  const first = await h.runtime.generate(owner, plan.id, signal(), approve)
  h.provider.resume.mockResolvedValueOnce(running)
  const inspect = vi.fn(async () => inspected)
  const result = await h.runtime.complete(owner, plan.id, signal(), completion, inspect)
  expect(result.quality).toEqual([inspected])
  expect(h.provider.resume).toHaveBeenCalledTimes(2)
  expect(h.provider.resume.mock.calls.every(([id]) => id === first.operationId)).toBe(true)
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
  await h.reopen()
  expect((await h.runtime.complete(owner, plan.id, signal(), completion, inspect)).quality).toEqual([inspected])
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
})

it.each(['needs_input', 'failed', 'cancelled', 'planned'] as const)('stops automatic completion at %s and never creates another operation', async (state) => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  await h.runtime.generate(owner, plan.id, signal(), approve)
  h.provider.resume.mockResolvedValue({ state, generated: false, outputs: [] })
  const inspect = vi.fn(async () => inspected)
  expect((await h.runtime.complete(owner, plan.id, signal(), completion, inspect)).receipt.state).toBe(state)
  expect(inspect).not.toHaveBeenCalled()
  expect(h.provider.resume).toHaveBeenCalledTimes(1)
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
})

it('keeps the original operation recoverable after the wait budget expires or inspection is interrupted', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  await h.runtime.generate(owner, plan.id, signal(), approve)
  const inspect = vi.fn(async () => inspected)
  const waiting = await h.runtime.complete(owner, plan.id, signal(), { ...completion, waitTimeoutMs: 5, pollIntervalMs: 100 }, inspect)
  expect(waiting.receipt.state).toBe('running')
  expect(inspect).not.toHaveBeenCalled()
  const cancelled = new AbortController()
  await expect(h.runtime.complete(owner, plan.id, cancelled.signal, completion, async () => {
    cancelled.abort(new Error('Stop inspection'))
    return inspected
  })).rejects.toThrow('Stop inspection')
  expect(h.runtime.status(owner, plan.id)).toMatchObject({ receipt: { state: 'generated' } })
  await h.reopen()
  expect((await h.runtime.complete(owner, plan.id, signal(), completion, inspect)).quality).toEqual([inspected])
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
})
