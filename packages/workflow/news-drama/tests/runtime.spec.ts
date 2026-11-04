/** Durable dispatch behavior under declined reviews, revisions, restart and transport failures. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MediaCanvasId, MediaOperationId, MediaProvider, MediaReceipt, MediaSubmission } from '@deepseek-ai/dsh-media-pavo'
import { expect, it, onTestFinished, vi } from 'vitest'
import { dramaDomain, DramaRuntime } from '../src/runtime.ts'
import { productionPrompt } from '../src/plan.ts'
import { brief, series } from './fixture.ts'

const owner = SessionId('drama-test')
const signal = () => new AbortController().signal
const approve = async () => {}
const running: MediaReceipt = { state: 'running', generated: false, outputs: [] }
async function fixture(configuredSeries = series) {
  const directory = await mkdtemp(join(tmpdir(), 'drama-test-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const provider = {
    modelSelection: 'agent' as const,
    preflight: vi.fn(async () => 'account-one'),
    createCanvas: vi.fn(async () => ({ canvasId: brandString<MediaCanvasId>('canvas_drama'), projectUrl: 'https://example.com/canvas/123' })),
    submit: vi.fn(async (_input: MediaSubmission, _signal: AbortSignal): Promise<MediaReceipt> => running),
    resume: vi.fn(async (_id: MediaOperationId, _signal: AbortSignal): Promise<MediaReceipt> => ({
      state: 'generated', generated: true, outputs: [{ url: 'https://example.com/video.mp4', mimeType: 'video/mp4' }],
    })),
  } satisfies MediaProvider
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: directory })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  let domain = await ctx.storageDomain.open(dramaDomain)
  let runtime = new DramaRuntime(domain, provider, 'test-provider', configuredSeries)
  onTestFinished(async () => { await runtime.dispose(); await domain.close() })
  return { provider, get runtime() { return runtime }, async reopen(identity = 'test-provider') {
    await runtime.dispose(); await domain.close(); domain = await ctx.storageDomain.open(dramaDomain)
    runtime = new DramaRuntime(domain, provider, identity, configuredSeries)
  } }
}

it('persists the reviewed prompt before dispatch and recovers after restart without another submission', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockImplementation(async (input) => {
    expect(h.runtime.status(owner, plan.id)?.operationId).toBe(input.operationId)
    expect(input.prompt).toBe(productionPrompt(plan))
    expect(input.referenceFiles).toEqual([])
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

it('retains an unknown outcome and stops recovery under a different environment or account', async () => {
  const h = await fixture()
  const plan = await h.runtime.prepare(owner, brief)
  h.provider.submit.mockRejectedValue(new Error('Disconnected'))
  expect((await h.runtime.generate(owner, plan.id, signal(), approve)).receipt.state).toBe('unknown')
  await h.reopen('other-provider')
  await expect(h.runtime.resume(owner, plan.id, signal())).rejects.toMatchObject({ code: 'PROVIDER_CHANGED' })
  await h.reopen()
  h.provider.preflight.mockResolvedValue('another-account')
  await expect(h.runtime.resume(owner, plan.id, signal())).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(h.provider.resume).not.toHaveBeenCalled()
  expect(h.provider.submit).toHaveBeenCalledTimes(1)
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

it('requires the established cast images before review or provider calls and binds both in cast order', async () => {
  const missing = await fixture({ ...series, requireReferenceImages: true })
  const unbound = await missing.runtime.prepare(owner, brief)
  const review = vi.fn(approve)
  await expect(missing.runtime.generate(owner, unbound.id, signal(), review))
    .rejects.toMatchObject({ code: 'CHARACTER_REFERENCES_REQUIRED' })
  expect(review).not.toHaveBeenCalled()
  expect(missing.provider.preflight).not.toHaveBeenCalled()
  expect(missing.provider.submit).not.toHaveBeenCalled()
  const files = ['lulu.jpg', 'lumei.jpg'].map(file => join(tmpdir(), file))
  const configured = { ...series, requireReferenceImages: true,
    cast: series.cast.map(actor => ({ ...actor, referenceFile: join(tmpdir(), actor.id === 'A' ? 'lulu.jpg' : 'lumei.jpg') })) }
  const bound = await fixture(configured)
  const plan = await bound.runtime.prepare(owner, brief)
  await bound.runtime.generate(owner, plan.id, signal(), approve)
  expect(bound.provider.submit.mock.calls[0]?.[0]).toMatchObject({ referenceFiles: files })
  expect(bound.provider.submit.mock.calls[0]?.[0].prompt).toContain('图片 1 = A（噜噜）；图片 2 = B（噜妹）')
  await bound.reopen()
  expect(bound.runtime.plan(owner, plan.id).series.cast.map(actor => actor.referenceFile)).toEqual(files)
})
