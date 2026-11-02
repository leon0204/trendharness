/** Production plans and persisted dispatch behavior under failures, restart and concurrent calls. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { briefSchema, resolvePlan, renderProductionPrompt } from '../src/plan.ts'
import type { MarketingBrief } from '../src/plan.ts'
import { MarketingRuntime } from '../src/runtime.ts'
import { marketingDomain } from '../src/storage.ts'
import { decodeReceipt } from '../src/pavo.ts'
import type { MediaOperationId, MediaProvider, MediaReceipt, MediaSubmission } from '../src/media.ts'
import { parseCanvasId } from '../src/media.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { prepareMarketingImages } from '../src/images.ts'
import { Config } from '../src/index.ts'
import { installTools } from '../src/tools.ts'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { directedBrief, quality } from './creative-fixture.ts'

const approve = async () => {}
const limits = { defaultDurationSeconds: 30, minShotSeconds: 2, maxShotSeconds: 8, maxSpeechCharsPerSecond: 5, quality }
const brief: MarketingBrief = { template: 'food-duo-table', product: '十翅一桶', facts: [{ text: '截图显示 39.8 元', source: '用户截图', confirmed: false }], unknowns: ['活动年份', '套餐组合'] }
const owner = SessionId('marketing-test')
const running: MediaReceipt = { state: 'running', generated: false, outputs: [] }
const complete: MediaReceipt = { state: 'generated', generated: true, outputs: [{ url: 'https://example.com/video.mp4', mimeType: 'video/mp4' }] }

function provider(modelSelection: MediaProvider['modelSelection'] = 'agent') {
  return {
    modelSelection,
    preflight: vi.fn(async () => 'account-1'),
    createCanvas: vi.fn(async () => ({ canvasId: parseCanvasId('canvas_test'), projectUrl: 'https://example.com/canvas/1' })),
    submit: vi.fn(async (_input: MediaSubmission, _signal: AbortSignal): Promise<MediaReceipt> => running),
    resume: vi.fn(async (_id: MediaOperationId, _signal: AbortSignal): Promise<MediaReceipt> => complete),
  } satisfies MediaProvider
}

async function fixture(selection: MediaProvider['modelSelection'] = 'agent') {
  const directory = await mkdtemp(join(tmpdir(), 'marketing-test-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: directory })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  const media = provider(selection)
  let domain = await ctx.storageDomain.open(marketingDomain)
  let runtime = new MarketingRuntime(domain, media, 'test-environment', limits)
  onTestFinished(async () => {
    await runtime.dispose(); await domain.close(); await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return { ctx, directory, media, get runtime() { return runtime }, async reopen() { await runtime.dispose(); await domain.close(); domain = await ctx.storageDomain.open(marketingDomain); runtime = new MarketingRuntime(domain, media, 'test-environment', limits) } }
}

it('resolves two stable adult characters, separate speaking/eating beats and shared references', () => {
  const plan = resolvePlan(brief, limits, 'explicit')
  expect(plan.actors.map(actor => actor.id)).toEqual(['A', 'B'])
  expect(plan.actors.every(actor => actor.age === 'adult')).toBe(true)
  expect(plan.shots.map(shot => shot.speaker)).toEqual(['A', 'B', 'A', 'B', 'A', 'B'])
  expect(plan.shots.every(shot => shot.references.includes('character-A') && shot.references.includes('scene-master'))).toBe(true)
  expect(plan.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0)).toBe(30)
  expect(plan.facts[0]!.confirmed).toBe(false)
  expect(plan.unknowns).toEqual(['活动年份', '套餐组合'])
  expect(plan.id).toBe(resolvePlan(brief, limits, 'explicit').id)
  expect(resolvePlan({ ...brief, scene: '居家厨房餐桌' }, limits, 'explicit').id).not.toBe(plan.id)
  const prompt = renderProductionPrompt(plan, 'explicit')
  expect(prompt).not.toContain(JSON.stringify(plan))
  expect(prompt).toContain(`角色 A：“${plan.shots[0]!.dialogue}”`)
  expect(prompt).toContain(`角色 B：“${plan.shots[1]!.dialogue}”`)
  expect(prompt).toContain('25–30 秒｜双人收尾')
})

it('reopens legacy and directed plans without rewriting them and submits the reviewed directed timeline', async () => {
  const h = await fixture()
  const legacy = await h.runtime.prepare(owner, brief)
  const directed = await h.runtime.prepare(owner, directedBrief)
  await h.reopen()
  expect(h.runtime.plan(owner, legacy.id)).toEqual(legacy)
  expect(h.runtime.plan(owner, directed.id)).toEqual(directed)
  await h.runtime.generate(owner, directed.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  expect(h.media.submit.mock.calls[0]![0].prompt).toBe(renderProductionPrompt(directed, 'agent'))
  expect(h.runtime.status(owner, directed.id)?.prompt).toContain('连续旁白与字幕')
})

it('rejects unknown fields, unsupported recipes, wrong cast size and unperformable dialogue', () => {
  expect(() => briefSchema.parse({ ...brief, apiKey: 'not-a-field' })).toThrow()
  expect(() => briefSchema.parse({ ...brief, template: 'unknown' })).toThrow()
  expect(() => briefSchema.parse({ ...brief, facts: [{ ...brief.facts[0], confirmed: true }] })).toThrow()
  expect(() => resolvePlan({ ...brief, actors: [] }, limits, 'explicit')).toThrow(/requires 2/)
  expect(() => resolvePlan({ ...brief, durationSeconds: 60 }, limits, 'explicit')).toThrow(/duration/)
  expect(() => resolvePlan({ ...brief, dialogue: Array(6).fill('这段口播太长'.repeat(8)) }, limits, 'explicit')).toThrow(/speaking budget/)
  const plan = resolvePlan({ ...brief, template: 'product-showcase' }, limits, 'explicit')
  expect(plan.actors).toHaveLength(0)
  expect(plan.shots.every(shot => shot.speaker === 'narrator')).toBe(true)
})

it('persists before submit and never submits the same plan twice across a restart', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.media.submit.mockImplementation(async (input) => {
    expect(h.runtime.status(owner, plan.id)?.operationId).toBe(input.operationId)
    return running
  })
  const first = await h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  await h.reopen()
  const repeated = await h.runtime.generate(owner, plan.id, undefined, { productFile: '/new-temporary-product.jpg', actors: [] }, new AbortController().signal, approve)
  expect(repeated.operationId).toBe(first.operationId)
  expect(h.media.submit).toHaveBeenCalledTimes(1)
  const done = await h.runtime.resume(owner, plan.id, new AbortController().signal)
  expect(done.receipt.state).toBe('generated')
  expect(done.receipt.projectUrl).toBe('https://example.com/canvas/1')
  expect(h.media.resume).toHaveBeenCalledWith(first.operationId, expect.any(AbortSignal))
  expect(() => h.runtime.status(SessionId('other'), plan.id)).toThrow(/current conversation/)
})

it('records an unknown submit outcome and recovers it without a paid retry', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.media.submit.mockRejectedValue(new Error('transport disconnected'))
  const result = await h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  expect(result.receipt.state).toBe('unknown')
  await h.reopen()
  await h.runtime.resume(owner, plan.id, new AbortController().signal)
  expect(h.media.submit).toHaveBeenCalledTimes(1)
  expect(h.media.resume).toHaveBeenCalledTimes(1)
})

it('blocks concurrent submissions and drains cancelled local waits before storage closes', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  const entered = Promise.withResolvers<undefined>()
  h.media.submit.mockImplementation(async (_input, signal) => {
    entered.resolve(undefined)
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    throw signal.reason
  })
  const active = h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  await entered.promise
  expect(() => h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)).toThrow(/active local operation/)
  await h.runtime.dispose()
  expect((await active).receipt.state).toBe('unknown')
})

it('rejects recovery under another account and does not fabricate a missing job', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  await expect(h.runtime.resume(owner, plan.id, new AbortController().signal)).rejects.toThrow(/Generate this plan/)
  await h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  h.media.preflight.mockResolvedValue('account-2')
  await expect(h.runtime.resume(owner, plan.id, new AbortController().signal)).rejects.toThrow(/original Pavo account/)
  expect(h.media.resume).not.toHaveBeenCalled()
})

it('keeps reviews and partial outputs distinct from planning and completed generation', () => {
  const id = brandString<MediaOperationId>('test-operation')
  const decode = (data: object, ok = true, code = 0) => decodeReceipt({ ok, data: { operation_id: id, ...data } }, code, id)
  expect(decode({ state: 'completed', generated: false }).state).toBe('planned')
  expect(decode({ state: 'completed', generated: true }).state).toBe('planned')
  expect(decode({ state: 'completed', generated: true, outputs: [{ url: 'https://example.com/v.mp4', mime_type: 'video/mp4' }] }).state).toBe('generated')
  const review = { event_id: 'opaque-review', questions: [{ options: [{ id: 'opaque-choice' }] }] }
  expect(decode({ state: 'awaiting_review', review })).toMatchObject({ state: 'needs_input', review })
  expect(decode({ state: 'completed', generated: true }, false, 5).state).toBe('unknown')
  expect(decode({ state: 'new-provider-state' }).state).toBe('unknown')
  expect(decode({ state: 'failed', events: [{ type: 'error', code: '009999', message: '服务内部错误' }] }, false, 3))
    .toMatchObject({ state: 'failed', generated: false, outputs: [], code: '009999', message: '服务内部错误' })
  expect(() => decodeReceipt({ ok: true, data: { operation_id: 'different', state: 'running' } }, 0, id)).toThrow(/different operation/)
  expect(() => decodeReceipt({ ok: false }, 3, id)).toThrow(/valid operation receipt/)
})

it('requires a deliberate identity choice and photos for named reference characters', () => {
  const actor = { name: '噜噜', appearance: '用户指定人物', wardrobe: '居家休闲服' }
  expect(() => briefSchema.parse({ ...brief, actors: [actor] })).toThrow(/Ask whether/)
  expect(() => briefSchema.parse({ ...brief, actors: [{ ...actor, identityMode: 'reference' }] })).toThrow(/Upload and bind/)
  expect(() => briefSchema.parse({ ...brief, actors: [{ ...actor, identityMode: 'fictional', referenceAttachmentId: `sha256:${'a'.repeat(64)}` }] })).toThrow(/requires identityMode/)
  expect(() => briefSchema.parse({ ...brief, actors: [{ ...actor, identityMode: 'reference', referenceAttachmentId: 'not-an-attachment' }] })).toThrow()
})

it('persists named photo bindings and refuses missing or swapped characters before provider preflight', async () => {
  const h = await fixture()
  const photoA = AttachmentId(`sha256:${'a'.repeat(64)}`)
  const photoB = AttachmentId(`sha256:${'b'.repeat(64)}`)
  const plan = await h.runtime.prepare(owner, { ...brief, template: 'food-duo-home', actors: [
    { name: '噜噜', identityMode: 'reference', referenceAttachmentId: photoA, appearance: '以用户照片为准', wardrobe: '居家休闲服' },
    { name: '噜妹', identityMode: 'reference', referenceAttachmentId: photoB, appearance: '以用户照片为准', wardrobe: '居家休闲服' },
  ] })
  await h.reopen()
  expect(h.runtime.plan(owner, plan.id).actors.map(actor => actor.name)).toEqual(['噜噜', '噜妹'])
  const signal = new AbortController().signal
  await expect(h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, signal, approve)).rejects.toMatchObject({ code: 'ACTOR_REFERENCE_MISSING' })
  await expect(h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [
    { actorId: 'A', attachmentId: photoB, file: '/actor-A.jpg' }, { actorId: 'B', attachmentId: photoA, file: '/actor-B.jpg' },
  ] }, signal, approve)).rejects.toMatchObject({ code: 'ACTOR_REFERENCE_MISSING' })
  expect(h.media.preflight).not.toHaveBeenCalled()
  await h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [
    { actorId: 'A', attachmentId: photoA, file: '/actor-A.jpg' }, { actorId: 'B', attachmentId: photoB, file: '/actor-B.jpg' },
  ] }, signal, approve)
  const input = h.media.submit.mock.calls[0]![0]
  expect(input.referenceFiles).toEqual(['/product.jpg', '/actor-A.jpg', '/actor-B.jpg'])
  expect(input.prompt).toContain('不要替换为随机角色')
  expect(input.prompt).toContain('居家餐桌')
  expect(input.prompt).toContain('角色 A（噜噜）')
  expect(input.prompt).toContain('角色 B（噜妹）')
  expect(input.prompt).toContain('使用独立附件 actor-A 的外观')
  expect(input.prompt).toContain('使用独立附件 actor-B 的外观')
  expect(input.prompt).not.toContain(photoA)
  expect(input.prompt).not.toContain(photoB)
})

it('keeps supplied cartoon designs non-human throughout the home plan and provider instructions', () => {
  const plan = resolvePlan(briefSchema.parse({ ...brief, template: 'food-duo-home', actors: [
    { name: '噜噜', kind: 'character', identityMode: 'reference', referenceAttachmentId: `sha256:${'a'.repeat(64)}`,
      appearance: '黄色圆润角色，头顶橙色果实', wardrobe: '橙色短裤' },
    { name: '噜妹', kind: 'character', identityMode: 'reference', referenceAttachmentId: `sha256:${'b'.repeat(64)}`,
      appearance: '黄色圆润角色，花边帽', wardrobe: '粉色连体衣' },
  ] }), limits, 'explicit')
  expect(plan.actors.map(actor => actor.age)).toEqual(['not_applicable', 'not_applicable'])
  expect(plan.scene).toContain('卡通角色')
  expect(renderProductionPrompt(plan, 'explicit')).toContain('不转换为真人')
  expect(renderProductionPrompt(plan, 'explicit')).not.toContain('成年朋友')
  expect(renderProductionPrompt(plan, 'explicit')).not.toContain('保持用户指定照片的脸部与发型')
})

it('rejects a superseded unsent plan after restart before contacting the provider', async () => {
  const h = await fixture()
  const old = await h.runtime.prepare(owner, brief)
  const current = await h.runtime.prepare(owner, { ...brief, scene: '家中餐桌' })
  await h.reopen()
  await expect(h.runtime.generate(owner, old.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve))
    .rejects.toThrow(current.id)
  expect(h.media.preflight).not.toHaveBeenCalled()
  expect(h.media.createCanvas).not.toHaveBeenCalled()
  expect(h.media.submit).not.toHaveBeenCalled()
  await h.runtime.generate(owner, current.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  expect(h.media.submit).toHaveBeenCalledTimes(1)
})

it('waits for review before every provider call and does not dispatch a declined plan', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  const entered = Promise.withResolvers<undefined>()
  const decision = Promise.withResolvers<undefined>()
  const work = h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal,
    async () => { entered.resolve(undefined); await decision.promise })
  const rejected = expect(work).rejects.toThrow('Keep editing')
  await entered.promise
  expect(h.media.preflight).not.toHaveBeenCalled()
  expect(h.media.createCanvas).not.toHaveBeenCalled()
  expect(h.media.submit).not.toHaveBeenCalled()
  decision.reject(new Error('Keep editing'))
  await rejected
  expect(h.runtime.status(owner, plan.id)).toBeUndefined()
  expect(h.media.preflight).not.toHaveBeenCalled()
})

it('rejects consent to a plan revised while the review was open', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  await expect(h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal,
    async () => { await h.runtime.prepare(owner, { ...brief, scene: '新场景' }) })).rejects.toMatchObject({ code: 'STALE_PLAN' })
  expect(h.media.preflight).not.toHaveBeenCalled()
  expect(h.media.submit).not.toHaveBeenCalled()
})

it('does not turn a cancelled review into a remote submission', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  const cancel = new AbortController()
  await expect(h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, cancel.signal,
    async () => { cancel.abort(new Error('Review cancelled')) })).rejects.toThrow('Review cancelled')
  expect(h.media.preflight).not.toHaveBeenCalled()
  expect(h.runtime.status(owner, plan.id)).toBeUndefined()
})


it.each([
  { confirmation: true, action: 'preview', choice: '确认并生成', reviews: 0, submits: 0 },
  { confirmation: true, action: 'generate', choice: '暂不生成', reviews: 1, submits: 0 },
  { confirmation: true, action: 'generate', choice: '确认并生成', reviews: 1, submits: 1 },
  { confirmation: false, action: 'generate', choice: '暂不生成', reviews: 0, submits: 1 },
])('enforces the configured review policy through the actual tool ($confirmation/$action/$choice)', async (scenario) => {
  const h = await fixture()
  await mountAgentLoopTestDependencies(h.ctx, { workingDirectory: true })
  const harness = await mountAgentLoopTestHarness(h.ctx)
  await h.ctx.plugin(UserQuestions)
  const agent = await harness.create(owner)
  const file = join(h.directory, 'product.jpg')
  await writeFile(file, 'test image bytes')
  const config = Config({ ...limits, requireConfirmation: scenario.confirmation, maxReferenceBytes: 1024, allowedTools: ['marketing_media'], pavo: {
    executable: 'pavo', cwd: h.directory, home: '/private/credentials', environment: 'test' as const,
    apiUrl: 'https://api-cn.example/api', webUrl: 'https://cn.example', waitSeconds: 1, timeoutMs: 2000, graceMs: 100, maxOutputBytes: 1024,
  } })
  installTools(h.ctx, h.runtime, config, await prepareMarketingImages(h.ctx))
  const ask = vi.fn(async (request: Parameters<typeof h.ctx.userQuestions.ask>[0]) => {
    const question = request.questions[0]!
    expect(question.intent).not.toHaveProperty('callId')
    expect(question.intent).toMatchObject({ kind: 'plan-review', approve: '确认并生成' })
    expect(question.detail).toContain(config.pavo.apiUrl)
    expect(question.detail).not.toContain(config.pavo.home)
    expect(h.media.preflight).not.toHaveBeenCalled()
    return { answers: [{ id: question.id, selected: [scenario.choice] }] }
  })
  h.ctx.on('user-questions/request', ask)
  const plan = await h.runtime.prepare(owner, brief)
  const batch = await h.ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
    type: 'tool-call', id: ToolCallId('media-review'), name: 'marketing_media',
    arguments: JSON.stringify({ action: scenario.action, plan_id: plan.id, reference_file: file }),
  }] })
  expect(batch.results[0]!.result.isError).toBe(false)
  expect(ask).toHaveBeenCalledTimes(scenario.reviews)
  expect(h.media.submit).toHaveBeenCalledTimes(scenario.submits)
  expect(h.media.createCanvas).toHaveBeenCalledTimes(scenario.submits)
  if (scenario.action === 'preview') {
    expect(JSON.stringify(batch.results)).toContain(renderProductionPrompt(plan, 'agent').slice(0, 40))
    expect(h.media.preflight).not.toHaveBeenCalled()
  }
})


it.each(['agent', 'explicit'] as const)('resolves and submits quality according to the provider, not a tool model override: %s', async (selection) => {
  const h = await fixture(selection)
  const overridden = { ...quality, videoModel: 'wan2.7', imageModel: 'other-image' }
  const plan = await h.runtime.prepare(owner, { ...directedBrief, quality: overridden })
  if (selection === 'agent') {
    expect(plan.quality).toEqual({ modelSelection: 'agent', videoResolution: 'fhd', imageResolution: 'hd', exportResolution: 'fhd' })
  } else expect(plan.quality).toEqual(overridden)
  await h.runtime.generate(owner, plan.id, undefined, { productFile: '/product.jpg', actors: [] }, new AbortController().signal, approve)
  const submission = h.media.submit.mock.calls[0]![0]
  expect(submission.quality).toEqual(plan.quality)
  expect(submission.prompt.includes('wan2.7')).toBe(selection === 'explicit')
  await h.reopen()
  expect(h.runtime.plan(owner, plan.id)).toEqual(plan)
})
