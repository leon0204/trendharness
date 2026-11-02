/** Loader-owned aliases delegate to real DSH preparation and streaming. */
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime, { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import Aliases from '../src/index.ts'

class Provider extends LlmAdapter {
  calls: GenerateOptions[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (model === 'missing') return Promise.reject(new LlmError('Unknown model', 'UNKNOWN_MODEL'))
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: options.model }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: options.model } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'trend-alias-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.llm = LlmRuntime
  ctx.loader.builtins.aliases = Aliases
  const provider = new Provider()
  ctx.loader.builtins.provider = {
    name: 'fixture-provider', inject: ['llm'],
    apply(owner: Context) { owner.effect(() => owner.llm.registerAdapter(['one', 'two'], provider)) },
  }
  const path = join(root, 'cordis.yml')
  await writeFile(path, [
    '- id: llm', '  name: cordis:llm',
    '- id: provider', '  name: cordis:provider',
    '- id: aliases', '  name: cordis:aliases', '  config:', '    aliases:',
    '      agent: { provider: one, model: first }',
    '      news_summary: { provider: two, model: second }',
  ].join('\n'))
  const includeId = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const aliasEntry = ctx.loader.resolve(includeId).subtree!.resolve('aliases')
  const replace = async (aliases: Record<string, { provider: string; model: string }>) => {
    const entry = aliasEntry
    entry.fiber!.resolveConfig({ aliases })
    await entry.update({ config: { aliases } })
    await entry.fiber!.await()
  }
  return { ctx, provider, replace, aliasEntry }
}

it('dispatches different aliases through the Loader-mounted DSH runtime', async () => {
  const { ctx, provider } = await fixture()
  const call = await ctx.llmAliases.prepare('news_summary', { maxTokens: 64 }, undefined, ['text'])
  const chunks = await collect(call.stream({ ...call.config, messages: [], sessionId: SessionId('alias-test') }))
  expect(chunks).toMatchInlineSnapshot(`
    [
      {
        "blockType": "text",
        "index": 0,
        "type": "block-start",
      },
      {
        "index": 0,
        "text": "second",
        "type": "text-delta",
      },
      {
        "block": {
          "text": "second",
          "type": "text",
        },
        "index": 0,
        "type": "block-end",
      },
      {
        "reason": {
          "kind": "stop",
        },
        "type": "finish",
      },
    ]
  `)
  expect(provider.calls[0]).toMatchObject({ provider: 'two', model: 'second', maxTokens: 64 })
  expect(ctx.llmAliases.resolve('agent')).toEqual({ provider: 'one', model: 'first' })
})

it('captures the old route while later preparations observe a config edit', async () => {
  const { ctx, replace, provider } = await fixture()
  const first = await ctx.llmAliases.prepare('agent')
  await replace({ agent: { provider: 'two', model: 'second' } })
  const second = await ctx.llmAliases.prepare('agent')
  for (const call of [first, second]) {
    await collect(call.stream({ ...call.config, messages: [], sessionId: SessionId('capture-test') }))
  }
  expect(provider.calls.map(({ provider, model }) => [provider, model])).toEqual([['one', 'first'], ['two', 'second']])
  expect(() => ctx.llmAliases.resolve('news_summary')).toThrow(expect.objectContaining({ code: 'UNKNOWN_MODEL_ALIAS' }))
})

it('rejects unknown names and inherited object properties without a provider call', async () => {
  const { ctx, provider } = await fixture()
  for (const name of ['unknown', 'constructor', '__proto__']) {
    expect(() => ctx.llmAliases.resolve(name)).toThrow(expect.objectContaining({ code: 'UNKNOWN_MODEL_ALIAS' }))
  }
  expect(provider.calls).toEqual([])
})

it('rejects image-dependent work on a text route before dispatch', async () => {
  const { ctx, provider } = await fixture()
  await expect(ctx.llmAliases.prepare('agent', {}, undefined, ['image'])).rejects.toMatchObject({ code: 'UNSUPPORTED_ALIAS_INPUT' })
  expect(provider.calls).toEqual([])
})

it('preserves cancellation and unknown-model errors', async () => {
  const { ctx, provider, replace } = await fixture()
  const controller = new AbortController()
  controller.abort(new Error('cancelled-by-test'))
  await expect(ctx.llmAliases.prepare('agent', {}, controller.signal)).rejects.toThrow('cancelled-by-test')
  await replace({ agent: { provider: 'one', model: 'missing' } })
  await expect(ctx.llmAliases.prepare('agent')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  expect(provider.calls).toEqual([])
})

it('returns an immutable selection and removes its service when unloaded', async () => {
  const { ctx, aliasEntry } = await fixture()
  expect(Object.isFrozen(ctx.llmAliases.resolve('agent'))).toBe(true)
  await aliasEntry.fiber!.dispose()
  expect(ctx.get('llmAliases')).toBeUndefined()
})

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}
