/** Real Loader, AgentLoop and native image messages exercise ordered recovery. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { createUserMessage, LlmAdapter, LlmError, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it, onTestFinished } from 'vitest'
import VisionReader, { validateRoutes } from '../src/index.ts'
import { installVisionTool } from '../src/tool.ts'

const routes = ['agnes', 'glm', 'ds'].map(name => ({ name, provider: name, model: 'vision', enabled: true }))
const image = { attachmentId: AttachmentId('test-image'), mediaType: 'image/png' as const, width: 1, height: 1, bytes: 67 }
class Provider extends LlmAdapter {
  calls: GenerateOptions[] = []
  failures = new Map<string, string>()
  pause: ((options: GenerateOptions) => Promise<void>) | undefined
  override resolveModel(provider: string, id: string) { return Promise.resolve({ provider, id, name: id, inputModalities: id === 'text-only' ? ['text' as const] : ['text' as const, 'image' as const] }) }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    await this.pause?.(options)
    const code = this.failures.get(options.provider)
    if (code) throw new LlmError('Simulated provider failure', code)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: '39.8 元；年份未知' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '39.8 元；年份未知' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
async function fixture(extra: Record<string, unknown> = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const adapter = new Provider()
  ctx.effect(() => ctx.llm.registerAdapter(['agnes', 'glm', 'ds'], adapter))
  await ctx.plugin(Loader)
  ctx.loader.builtins.vision = VisionReader
  const config = { routes, fallback: true, timeoutMs: 1000, maxTokens: 1024, retryableCodes: ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'], ...extra }
  const id = await ctx.loader.create({ name: 'cordis:vision', config })
  await ctx.loader.await()
  const parent = await harness.create(SessionId('parent'), { provider: 'ds', model: 'vision' })
  const read = (signal = new AbortController().signal) => ctx.visionReader.read(parent, image, '读取价格，不要补全年份', ToolCallId('image-call'), signal)
  return { ctx, adapter, parent, read, entry: ctx.loader.resolve(id), config }
}
it('resolves complete upload IDs and displayed digests only within the calling conversation', async () => {
  const { ctx, parent, adapter } = await fixture()
  installVisionTool(ctx, ctx.visionReader)
  const digest = 'a'.repeat(64)
  const uploaded = { ...image, attachmentId: AttachmentId(`sha256:${digest}`) }
  parent.session.append('user/message', createUserMessage({ content: [{ type: 'image', attachment: uploaded }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  for (const id of [uploaded.attachmentId, digest, 'b'.repeat(64)]) {
    const batch = await ctx.tools.execute({
      agent: parent, signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: ToolCallId(`image-${id}`), name: 'analyze_image', arguments: JSON.stringify({ attachment_id: id, instruction: 'Read price' }) }],
    })
    expect(batch.results[0]!.result.isError).toBe(id.startsWith('b'))
  }
  expect(adapter.calls).toHaveLength(2)
  expect(adapter.calls.every(call => call.messages.flatMap(message => message.content).some(block => block.type === 'image' && block.attachment.attachmentId === uploaded.attachmentId))).toBe(true)
})
it('prefers Agnes, logs a native image and restricts the analysis session to no tools', async () => {
  const { adapter, read, ctx } = await fixture()
  const result = await read()
  expect(result).toMatchObject({ provider: 'agnes', text: '39.8 元；年份未知', attempts: [{ status: 'succeeded', provider: 'agnes' }] })
  expect(adapter.calls).toHaveLength(1)
  expect(adapter.calls[0]!.messages.flatMap(message => message.content)).toContainEqual({ type: 'image', attachment: image })
  expect(adapter.calls[0]!.tools ?? []).toEqual([])
  expect(ctx.agents.get(SessionId(result.attempts[0]!.sessionId!))).toBeUndefined()
})
it('falls back Agnes → GLM → DeepSeek, preserving each failed attempt', async () => {
  const { adapter, read } = await fixture()
  adapter.failures.set('agnes', 'RATE_LIMIT'); adapter.failures.set('glm', 'SERVER')
  const result = await read()
  expect(result.provider).toBe('ds')
  expect(result.attempts.map(({ provider, status, code }) => ({ provider, status, code }))).toEqual([
    { provider: 'agnes', status: 'failed', code: 'RATE_LIMIT' },
    { provider: 'glm', status: 'failed', code: 'SERVER' },
    { provider: 'ds', status: 'succeeded', code: undefined },
  ])
})
it('skips disabled entries and observes the saved priority on the next read', async () => {
  const { adapter, read, entry, config } = await fixture()
  await read()
  await entry.update({ config: { ...config, routes: [{ ...routes[2]!, enabled: false }, routes[1]!, routes[0]!] } })
  await entry.fiber!.await()
  expect((await read()).provider).toBe('glm')
  expect(adapter.calls.map(call => call.provider)).toEqual(['agnes', 'glm'])
})
it('stops on auth failures and when fallback is disabled', async () => {
  const first = await fixture()
  first.adapter.failures.set('agnes', 'AUTH')
  await expect(first.read()).rejects.toMatchObject({ code: 'AUTH' })
  expect(first.adapter.calls).toHaveLength(1)
  const second = await fixture({ fallback: false })
  second.adapter.failures.set('agnes', 'RATE_LIMIT')
  await expect(second.read()).rejects.toMatchObject({ code: 'VISION_ROUTES_EXHAUSTED' })
  expect(second.adapter.calls).toHaveLength(1)
})
it('rejects an unsupported image model before sending an image', async () => {
  const { adapter, read } = await fixture({ routes: [{ ...routes[0]!, model: 'text-only' }] })
  await expect(read()).rejects.toMatchObject({ code: 'UNSUPPORTED_VISION_MODEL' })
  expect(adapter.calls).toHaveLength(0)
})
it('caller cancellation never starts the next provider', async () => {
  const { adapter, read } = await fixture()
  const cancel = new AbortController()
  adapter.pause = async () => { cancel.abort(new Error('User cancelled')) }
  await expect(read(cancel.signal)).rejects.toThrow('User cancelled')
  expect(adapter.calls).toHaveLength(1)
})
it('rejects empty, disabled-only and duplicated priorities before analysis', () => {
  for (const value of [[], routes.map(route => ({ ...route, enabled: false })), [routes[0]!, routes[0]!]]) {
    expect(() => validateRoutes(value)).toThrow()
  }
})
it('keeps an in-flight priority list when settings change during the first provider', async () => {
  const { adapter, read, entry, config } = await fixture()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  adapter.failures.set('agnes', 'RATE_LIMIT')
  adapter.pause = async (options) => {
    if (options.provider !== 'agnes') return
    entered.resolve(undefined)
    await release.promise
  }
  const result = read()
  await entered.promise
  await entry.update({ config: { ...config, routes: [routes[2]!, routes[1]!, routes[0]!] } })
  release.resolve(undefined)
  expect((await result).provider).toBe('glm')
  expect((await read()).provider).toBe('ds')
})
it('disposes a timed-out provider before trying the next enabled model', async () => {
  const { adapter, read } = await fixture()
  adapter.pause = async (options) => {
    if (options.provider !== 'agnes') return
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted) resolve()
      else options.signal?.addEventListener('abort', () => { resolve() }, { once: true })
    })
    options.signal?.throwIfAborted()
  }
  const result = await read()
  expect(result.provider).toBe('glm')
  expect(result.attempts[0]).toMatchObject({ provider: 'agnes', status: 'failed', code: 'TIMEOUT' })
})
