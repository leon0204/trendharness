/** Loader-mounted tools exercise real libass output and leave original media unchanged. */
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import * as Media from '../src/index.ts'
import type { MediaPostprocessConfig } from '../src/runtime.ts'

const run = promisify(execFile)
// FFmpeg is an optional deployment dependency; only the real media test needs it.
const hasMediaPrograms = ['ffmpeg', 'ffprobe'].every((program) => {
  const check = spawnSync(program, ['-version'], { timeout: 5000 })
  if (check.error && 'code' in check.error && check.error.code === 'ENOENT') return false
  if (check.error) throw check.error
  if (check.status !== 0) throw new Error(`${program} version check failed`)
  return true
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'media-postprocess-test-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(LocalSubprocess)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.media = Media
  const config: MediaPostprocessConfig = {
    outputRoot: join(root, 'output'), ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', allowedDownloadHosts: ['media.example.com'],
    maxVideoBytes: 10_000_000, maxDurationSeconds: 30, timeoutMs: 30_000, graceMs: 1000, maxOutputBytes: 1_048_576,
    fontName: 'Arial', fontSizeRatio: 0.055, bottomMarginRatio: 0.16, maxCharsPerLine: 16, maxLines: 2, crf: 18, preset: 'veryfast',
  }
  const file = join(root, 'cordis.yml')
  await writeFile(file, JSON.stringify([{ id: 'media', name: 'cordis:media', config }]))
  const include = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
  await ctx.loader.await()
  const entry = ctx.loader.resolve(include).subtree!.resolve('media')
  const agent = await harness.create(SessionId('subtitle-test'))
  return { ctx, root, agent, entry }
}

it.skipIf(!hasMediaPrograms)('burns visible subtitles through the registered tool, retains audio and cleans temporary media', async () => {
  const { ctx, root, agent, entry } = await fixture()
  const source = join(root, 'source.mp4')
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x568:r=10:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', source])
  const original = await readFile(source)
  const result = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{ type: 'tool-call',
    id: ToolCallId('subtitles-test'), name: 'video_subtitles', arguments: JSON.stringify({ video_file: source,
      cues: [{ startSeconds: 0, endSeconds: 1, text: 'Hello captions' }, { startSeconds: 1, endSeconds: 2, text: 'Second line' }] }),
  }] })
  expect(result.results[0]?.result.isError).toBeFalsy()
  const text = result.results[0]?.result.content.find(item => item.type === 'text')
  if (text?.type !== 'text') throw new Error('Expected subtitle result')
  const output = z.object({ videoFile: z.string(), subtitleFile: z.string(), manifestFile: z.string(),
    width: z.number(), audioSyncVerified: z.boolean() }).parse(JSON.parse(text.text))
  expect(output.width).toBe(320)
  expect(output.audioSyncVerified).toBe(false)
  expect(await readFile(source)).toEqual(original)
  expect(await readFile(output.subtitleFile, 'utf8')).toContain('00:00:01,000 --> 00:00:02,000')
  expect(JSON.parse(await readFile(output.manifestFile, 'utf8'))).toMatchObject({ timing: 'provided-timeline', audioSyncVerified: false })
  const audioHash = async (file: string) => (await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'md5', '-'])).stdout
  expect(await audioHash(output.videoFile)).toBe(await audioHash(source))
  const { stdout: pixels } = await run('ffmpeg', [
    '-v', 'error', '-ss', '0.5', '-i', output.videoFile, '-frames:v', '1',
    '-vf', 'crop=320:160:0:360,format=gray', '-f', 'rawvideo', '-',
  ], { encoding: 'buffer' })
  expect([...pixels].filter(value => value > 100).length).toBeGreaterThan(20)
  const ownerDir = (await readdir(join(root, 'output')))[0]!
  expect((await readdir(join(root, 'output', ownerDir))).some(name => name.startsWith('.render-'))).toBe(false)
  await entry.fiber!.dispose()
  expect(ctx.get('mediaPostprocess')).toBeUndefined()
  expect(ctx.tools.definitions().some(tool => tool.name === 'video_subtitles')).toBe(false)
}, 45_000)

it('does not create output after cancellation or accept a missing source', async () => {
  const { ctx, root, agent } = await fixture()
  const request = { source: { kind: 'file' as const, path: join(root, 'missing.mp4') }, cues: [{ startSeconds: 0, endSeconds: 1, text: 'Hi' }], offsetSeconds: 0, sourceReference: 'test' }
  const stopped = new AbortController(); stopped.abort(new Error('user stopped'))
  await expect(ctx.mediaPostprocess.render(agent.id, root, request, stopped.signal)).rejects.toThrow('user stopped')
  await expect(ctx.mediaPostprocess.render(agent.id, root, request, new AbortController().signal)).rejects.toThrow()
  const ownerDir = (await readdir(join(root, 'output')))[0]!
  expect(await readdir(join(root, 'output', ownerDir))).toEqual([])
})
