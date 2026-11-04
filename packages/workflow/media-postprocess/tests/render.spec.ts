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
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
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

async function fixture(music = false) {
  const root = await mkdtemp(join(tmpdir(), 'media-postprocess-test-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(LocalSubprocess)
  const harness = await mountAgentLoopTestHarness(ctx)
  if (music) {
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') })
    await ctx.plugin(StorageDomain, { backend: 'json' })
  }
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.media = Media
  const config: MediaPostprocessConfig = {
    ...music ? { music: { maxBytes: 8000000, maxTracks: 5, maxDurationSeconds: 100, defaultGainDb: -18, fadeSeconds: 0.2 } } : {},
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
  return { ctx, root, agent, entry, config }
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

it.skipIf(!hasMediaPrograms)('retains multiple tracks and defaults across reload, and mixes BGM without reencoding video', async () => {
  const { ctx, root, agent, entry, config } = await fixture(true)
  await ctx.inject(['mediaMusic'], () => {})
  const audio = join(root, 'short.wav')
  const source = join(root, 'speech.mp4')
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.7', audio])
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x568:r=10:d=2', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', source])
  const bytes = await readFile(audio)
  const track = await ctx.mediaMusic.importAudio('常用新闻配乐.wav', bytes.toString('base64'))
  expect(await ctx.mediaMusic.importAudio('same.wav', bytes.toString('base64'))).toEqual(track)
  const secondAudio = join(root, 'second.wav')
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.8', secondAudio])
  const secondTrack = await ctx.mediaMusic.importAudio('科技新闻配乐.wav', (await readFile(secondAudio)).toString('base64'))
  expect(secondTrack.id).not.toBe(track.id)
  const chosen = await ctx.mediaMusic.choose('news', track.id, -18)
  expect((await ctx.mediaMusic.list('news')).tracks).toHaveLength(2)
  expect((await ctx.mediaMusic.list('marketing')).selection.track).toBeNull()
  const retainedFile = await ctx.mediaPostprocess.musicFile(track.id, new AbortController().signal)
  expect((await readFile(retainedFile)).length).toBeGreaterThan(0)
  expect(await ctx.mediaMusic.preview(track.id)).toMatch(/^data:audio\/mp4;base64,/)
  const original = await readFile(source)
  const result = await ctx.mediaPostprocess.mixMusic(agent.id, root, { kind: 'file', path: source }, chosen, new AbortController().signal)
  expect(result).toMatchObject({ state: 'completed', originalAudioRetained: true, videoReencoded: false, width: 320, height: 568 })
  expect(result.durationSeconds).toBeCloseTo(2, 1)
  expect(await readFile(source)).toEqual(original)
  const hash = async (file: string, stream: string) => (await run('ffmpeg', ['-v', 'error', '-i', file, '-map', stream, '-c', 'copy', '-f', 'md5', '-'])).stdout
  expect(await hash(result.videoFile, '0:v:0')).toBe(await hash(source, '0:v:0'))
  expect(await hash(result.videoFile, '0:a:0')).not.toBe(await hash(source, '0:a:0'))
  await entry.fiber!.dispose()
  expect(ctx.get('mediaMusic')).toBeUndefined()
  const reloaded = await ctx.loader.create({ name: 'cordis:media', config })
  await ctx.loader.await()
  await ctx.inject(['mediaMusic'], () => {})
  expect((await ctx.mediaMusic.list('news')).tracks.map(item => item.id)).toEqual([track.id, secondTrack.id])
  expect((await ctx.mediaMusic.list('news')).selection).toEqual(chosen)
  await ctx.mediaMusic.choose('news', secondTrack.id, -16)
  expect((await ctx.mediaMusic.list('news')).selection.track?.id).toBe(secondTrack.id)
  await ctx.mediaMusic.choose('news', null, -18)
  expect(chosen.track?.id).toBe(track.id)
  expect((await ctx.mediaMusic.list('news')).selection.track).toBeNull()
  await expect(ctx.mediaMusic.importAudio('invalid.mp3', Buffer.from('not audio').toString('base64'))).rejects.toThrow()
  expect((await ctx.mediaMusic.list('news')).tracks).toHaveLength(2)
  await ctx.loader.resolve(reloaded).fiber!.dispose()
  expect(ctx.get('mediaMusic')).toBeUndefined()
  expect(ctx.tools.definitions().some(tool => tool.name === 'media_music')).toBe(false)
}, 45000)

it.skipIf(!hasMediaPrograms)('imports a multi-megabyte audio file and rejects malformed uploads without losing the library', async () => {
  const { ctx, root } = await fixture(true)
  await ctx.inject(['mediaMusic'], () => {})
  const audio = join(root, 'full-track.wav')
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=60:sample_rate=48000', audio])
  const bytes = await readFile(audio)
  expect(bytes.length).toBeGreaterThan(3_500_000)
  const encoded = bytes.toString('base64')
  const track = await ctx.mediaMusic.importAudio('full-track.wav', encoded)
  expect(track.durationSeconds).toBeCloseTo(60, 1)
  expect(await ctx.mediaMusic.importAudio('duplicate.wav', encoded)).toEqual(track)
  for (const invalid of [encoded + '\n', '@' + encoded, 'Zh==']) {
    await expect(ctx.mediaMusic.importAudio('invalid.wav', invalid)).rejects.toMatchObject({ details: { reason: 'MUSIC_ENCODING' } })
  }
  await expect(ctx.mediaMusic.importAudio('too-large.wav', 'A'.repeat(10_666_672))).rejects.toMatchObject({ details: { reason: 'MUSIC_SIZE' } })
  expect((await ctx.mediaMusic.list('news')).tracks).toEqual([track])
}, 45000)

it.skipIf(!hasMediaPrograms)('decodes the entire video, retains measured evidence and frames without changing its bytes', async () => {
  const { ctx, root, agent } = await fixture()
  const source = join(root, 'inspect.mp4')
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x568:rate=10:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', source])
  const original = await readFile(source)
  const evidence = await ctx.mediaPostprocess.inspect(agent.id, root, { kind: 'file', path: source }, { frameCount: 3, frameMaxWidth: 720 }, new AbortController().signal)
  expect(evidence).toMatchObject({ width: 320, height: 568, hasAudio: true, decoded: true,
    frames: [{ seconds: 1 / 3 }, { seconds: 1 }, { seconds: 5 / 3 }] })
  expect(await readFile(evidence.videoFile)).toEqual(original)
  expect(await readFile(source)).toEqual(original)
  expect(JSON.parse(await readFile(evidence.manifestFile, 'utf8'))).toEqual(evidence)
  for (const frame of evidence.frames) {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', frame.file])
    const metadata: unknown = JSON.parse(stdout)
    expect(metadata).toMatchObject({ streams: [{ width: 320, height: 568 }] })
  }
  const rejected = new AbortController(); rejected.abort(new Error('Cancelled check'))
  await expect(ctx.mediaPostprocess.inspect(agent.id, root, { kind: 'file', path: source }, { frameCount: 3, frameMaxWidth: 720 }, rejected.signal)).rejects.toThrow('Cancelled check')
}, 45_000)
