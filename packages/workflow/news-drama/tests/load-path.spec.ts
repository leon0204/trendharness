/** Real Loader composition exercises tools, review policy and effect disposal without paid media calls. */
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as MediaPavo from '@deepseek-ai/dsh-media-pavo'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as Drama from '../src/index.ts'
import { planSchema } from '../src/plan.ts'
import { brief, series } from './fixture.ts'

async function fixture(requireConfirmation: boolean, selection: string) {
  const directory = await mkdtemp(join(tmpdir(), 'drama-loader-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(Subprocess)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: directory })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(UserQuestions)
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.drama = Drama
  ctx.loader.builtins.media = MediaPavo
  const path = join(directory, 'cordis.yml')
  await writeFile(path, JSON.stringify([
    { id: 'media', name: 'cordis:media', config: { executable: 'pavo', cwd: directory, environment: 'test',
      apiUrl: 'https://example.com/api', webUrl: 'https://example.com', waitSeconds: 1, timeoutMs: 2000, graceMs: 100, maxOutputBytes: 1048576 } },
    { id: 'drama', name: 'cordis:drama', config: { series, requireConfirmation, allowedTools: ['drama_catalog', 'drama_plan', 'drama_media'] } },
  ]))
  const includeId = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const agent = await harness.create(SessionId('drama-loader-test'))
  const preflight = vi.spyOn(ctx.pavoMedia, 'preflight').mockResolvedValue('account-test')
  const create = vi.spyOn(ctx.pavoMedia, 'createCanvas').mockResolvedValue({ canvasId: brandString<MediaPavo.MediaCanvasId>('canvas_test') })
  const submit = vi.spyOn(ctx.pavoMedia, 'submit').mockResolvedValue({ state: 'running', generated: false, outputs: [] })
  const ask = vi.fn(async (request: Parameters<typeof ctx.userQuestions.ask>[0]) => {
    expect(preflight).not.toHaveBeenCalled()
    expect(request.questions[0]?.detail).not.toContain('非新闻现场')
    expect(request.questions[0]?.intent).toMatchObject({ kind: 'plan-review', approve: '确认并生成' })
    return { answers: [{ id: 'drama-generation', selected: [selection] }] }
  })
  ctx.on('user-questions/request', ask)
  let ordinal = 0
  const call = async (name: string, args: object) => {
    const result = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
      type: 'tool-call', id: ToolCallId(`call-${++ordinal}`), name, arguments: JSON.stringify(args),
    }] })
    expect(result.results[0]?.result.isError, JSON.stringify(result)).toBe(false)
    const block = result.results[0]?.result.content.find(item => item.type === 'text')
    if (block?.type !== 'text') throw new Error('Missing tool result text')
    const value: unknown = JSON.parse(block.text)
    return value
  }
  return { ctx, preflight, create, submit, ask, call,
    entry: ctx.loader.resolve(includeId).subtree!.resolve('drama'),
    mediaEntry: ctx.loader.resolve(includeId).subtree!.resolve('media') }
}

it.each([
  { required: true, selection: '确认并生成', submits: 1, asks: 1 },
  { required: true, selection: '继续修改', submits: 0, asks: 1 },
  { required: false, selection: '继续修改', submits: 1, asks: 0 },
])('loads the plugin and enforces generation review ($required/$selection)', async (scenario) => {
  const h = await fixture(scenario.required, scenario.selection)
  const catalog = z.object({ series: z.object({ title: z.string() }) }).parse(await h.call('drama_catalog', {}))
  expect(catalog.series.title).toBe(series.title)
  const result = z.object({ plan: planSchema }).parse(await h.call('drama_plan', brief))
  const preview = z.object({ state: z.literal('preview'), productionPrompt: z.string() }).parse(await h.call('drama_media', { action: 'preview', plan_id: result.plan.id }))
  expect(preview.productionPrompt).toContain(brief.shots[0]!.dialogue)
  expect(h.preflight).not.toHaveBeenCalled()
  await h.call('drama_media', { action: 'generate', plan_id: result.plan.id })
  expect(h.ask).toHaveBeenCalledTimes(scenario.asks)
  expect(h.submit).toHaveBeenCalledTimes(scenario.submits)
  expect(h.create).toHaveBeenCalledTimes(scenario.submits)
  if (scenario.submits) expect(h.submit.mock.calls[0]?.[0].prompt).toBe(preview.productionPrompt)
  await h.entry.fiber!.dispose()
  expect(h.ctx.tools.get('drama_catalog')).toBeUndefined()
  expect(h.ctx.tools.get('drama_plan')).toBeUndefined()
  expect(h.ctx.tools.get('drama_media')).toBeUndefined()
  await h.mediaEntry.fiber!.dispose()
  expect(h.ctx.get('pavoMedia')).toBeUndefined()
})

it.each([true, false])('applies a review-policy change to an existing script without remounting: required=%s', async (required) => {
  const h = await fixture(!required, '继续修改')
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('drama_plan', brief))
  const fiber = h.entry.fiber
  await h.entry.update({ config: { ...z.record(z.string(), z.unknown()).parse(h.entry.options.config), requireConfirmation: required } })
  await h.ctx.loader.await()
  expect(h.entry.fiber).toBe(fiber)
  expect(await h.call('drama_catalog', {})).toMatchObject({ requireConfirmation: required })
  expect(await h.call('drama_media', { action: 'preview', plan_id: plan.id })).toMatchObject({ requireConfirmation: required })
  expect(h.preflight).not.toHaveBeenCalled()
  await h.call('drama_media', { action: 'generate', plan_id: plan.id })
  expect(h.ask).toHaveBeenCalledTimes(required ? 1 : 0)
  expect(h.submit).toHaveBeenCalledTimes(required ? 0 : 1)
})
