/** Real Loader composition records prepared copy and denies duplicate browser attempts. */
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Publishing from '../src/index.ts'
import * as BrowserAdapter from '../src/douyin.ts'

it('loads publishing tools, saves grounded copy, fills once and unregisters on disposal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'publishing-loader-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); vi.restoreAllMocks() })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include; ctx.loader.builtins.publishing = Publishing
  const configFile = join(root, 'cordis.yml')
  await writeFile(configFile, JSON.stringify([{ id: 'publishing', name: 'cordis:publishing', config: {
    stateRoot: root, executablePath: '/fixture/chromium', launchTimeoutMs: 1000, stepTimeoutMs: 1000, uploadTimeoutMs: 1000, pollIntervalMs: 100,
  } }]))
  const include = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configFile).href } })
  await ctx.loader.await()
  const entry = ctx.loader.resolve(include).subtree!.resolve('publishing')
  await entry.fiber!.await()
  const agent = await harness.create(SessionId('publishing-test'))
  let ordinal = 0
  const call = async (name: string, args: object) => {
    const result = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId(`call-${++ordinal}`), name, arguments: JSON.stringify(args) }] })
    const value = result.results[0]!.result
    return value
  }
  const file = join(root, 'fixture.mp4')
  await writeFile(file, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom00000000')]))
  const prepared = await call('publish_prepare', { video: file, title: '科技新进展', caption: '据公开报道整理。', tags: ['科技资讯'], source_summary: '用户选择了已完成的科技新闻视频。' })
  expect(prepared.isError).not.toBe(true)
  const text = prepared.content.find(item => item.type === 'text')
  if (text?.type !== 'text') throw new Error('Missing preparation result')
  const value = JSON.parse(text.text) as { draftId: string; title?: string; copy: { title: string } }
  expect(value.copy.title).toBe('科技新进展')
  const browser = vi.spyOn(BrowserAdapter, 'runPublishing').mockResolvedValue({ state: 'awaiting_manual_publish', stage: 'awaiting_manual_publish', reportFile: '/fixture/result.json', screenshots: ['/fixture/filled.png'] })
  const filled = await call('publish_fill', { draft_id: value.draftId })
  expect(filled.isError).not.toBe(true)
  await call('publish_fill', { draft_id: value.draftId })
  expect(browser).toHaveBeenCalledTimes(1)
  expect(ctx.tools.get('publish')).toBeUndefined()
  await entry.fiber!.dispose()
  expect(ctx.tools.get('publish_prepare')).toBeUndefined()
  expect(ctx.tools.get('publish_fill')).toBeUndefined()
})
