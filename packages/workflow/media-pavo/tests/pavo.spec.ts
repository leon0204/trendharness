/** Exercise ordered uploads, one Agent dispatch and project links through real bounded subprocesses. */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { PavoMediaProvider, projectLink } from '../src/provider.ts'
import { parseCanvasId, type MediaOperationId } from '../src/media.ts'
import { resolveMediaReply, type MediaReviewId, type MediaConversationId } from '../src/review.ts'

async function fixture(rejectPhoto: boolean, rejectAudio = false, maxReferenceImages = 10) {
  const directory = await mkdtemp(join(tmpdir(), 'pavo-reference-test-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const script = join(directory, 'cli.mjs')
  const trace = join(directory, 'trace.jsonl')
  await writeFile(script, `
import { readFileSync, appendFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
let data;
if (args[0] === 'account') {
  data = { user_info: { id: 'account-test' } };
} else if (args[0] === 'model') {
  throw new Error('Canvas Agent must choose models; Harness must not query model capabilities');
} else if (args[0] === 'file') {
  const name = basename(value('--path'));
  const audio = name.endsWith('.mp3');
  data = { public_url: 'https://media.example/' + name, content_type: audio ? 'audio/mpeg' : 'image/jpeg', moderation_status: (audio ? ${rejectAudio} : ${rejectPhoto}) ? 'error' : audio ? 'not_required' : 'passed' };
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({command:'upload', name, home:process.env.PAVO_HOME, api:value('--api-url'), environment:value('--env')}) + '\\n');
} else if (args[0] === 'agent' && args[1] === 'reply') {
  const file = value('--answers-file');
  const input = JSON.parse(readFileSync(file, 'utf8'));
  const conversation = value('--conversation');
  const operation = 'review-' + createHash('sha256').update(JSON.stringify({conversation, review: input.review_id})).digest('hex').slice(0,32);
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({command:'reply', input, file, conversation}) + '\\n');
  data = {operation_id:operation, conversation_id:conversation, state:'running', generated:false};
} else {
  const input = args.includes('--input-json') ? JSON.parse(readFileSync(value('--input-json'), 'utf8')) : { prompt: value('--prompt'), models: args.includes('--model') ? value('--model') : null };
  const conversation = args.includes('--conversation') ? value('--conversation') : undefined;
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({command:'run', input, conversation, file:value('--input-json'), references:args.includes('--file')}) + '\\n');
  data = {operation_id:value('--operation-id'), conversation_id:conversation, state:'completed', generated:false, project_url:'http://localhost:3000/canvas/123?canvas_uuid=canvas_test&project_uuid=cvs_test'};
}

process.stdout.write(JSON.stringify({ok:true,data}));
`)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Subprocess)
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'resolveExecutable').mockResolvedValue(process.execPath)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec, argv: [process.execPath, script, ...spec.argv.slice(1)] }))
  const provider = new PavoMediaProvider(ctx.subprocess, {
    executable: 'pavo-fixture', cwd: directory, home: join(directory, 'cn-store'),
    environment: 'testcn', apiUrl: 'https://api.example/api', webUrl: 'http://localhost:3000',
    projectWebUrl: 'https://test.example', waitSeconds: 1, timeoutMs: 5000, graceMs: 100, maxOutputBytes: 10000,
    maxReferenceImages, referenceDownload: { allowedHosts: ['example.com'], maxBytes: 1024, timeoutMs: 1000 },
  }, { processPathFromHostPath: path => path })
  return { provider, trace, directory }
}

it('uploads each role once, sends one ordered input document and removes the temporary document', async () => {
  const h = await fixture(false)
  const result = await h.provider.submit({
    operationId: brandString<MediaOperationId>('reference-test'), canvasId: parseCanvasId('canvas_test'),
    prompt: '居家试吃；角色 A 是噜噜，角色 B 是噜妹', referenceFiles: ['/product.jpg', '/actor-A.jpg', '/actor-B.jpg'],
  }, new AbortController().signal)
  const entry = z.object({ command: z.string(), name: z.string().optional(), home: z.string().optional(),
    api: z.string().optional(), environment: z.string().optional(), file: z.string().optional(),
    input: z.object({ prompt: z.array(z.object({ value: z.string(), filename: z.string().optional() })) }).optional() })
  const trace = (await readFile(h.trace, 'utf8')).trim().split('\n').map(line => entry.parse(JSON.parse(line)))
  expect(trace.slice(0, 3)).toEqual(['product.jpg', 'actor-A.jpg', 'actor-B.jpg'].map(name => ({
    command: 'upload', name, home: join(h.directory, 'cn-store'), api: 'https://api.example/api', environment: 'testcn',
  })))
  expect(trace.map(item => item.command)).toEqual(['upload', 'upload', 'upload', 'run'])
  expect(trace[3]?.input?.prompt.map(item => item.filename ?? item.value)).toEqual(['居家试吃；角色 A 是噜噜，角色 B 是噜妹', 'product.jpg', 'actor-A.jpg', 'actor-B.jpg'])
  expect(result.projectUrl).toBe('https://test.example/canvas/123?canvas_uuid=canvas_test&project_uuid=cvs_test')
  await expect(readFile(trace[3]!.file!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('starts an explicit follow-up in the existing conversation without uploading references again', async () => {
  const h = await fixture(false)
  const result = await h.provider.continue({ operationId: brandString<MediaOperationId>('followup-test'),
    conversationId: brandString<MediaConversationId>('333'), prompt: 'Inspect existing tasks and continue.' }, new AbortController().signal)
  expect(result).toMatchObject({ state: 'planned', conversationId: '333' })
  const trace = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(trace).toEqual([expect.objectContaining({ command: 'run', conversation: '333', references: false,
    input: { prompt: 'Inspect existing tasks and continue.', models: null } })])
})

it('stops before Agent dispatch when image inspection returns error', async () => {
  const h = await fixture(true)
  await expect(h.provider.submit({
    operationId: brandString<MediaOperationId>('reference-test'), canvasId: parseCanvasId('canvas_test'),
    prompt: 'test', referenceFiles: ['/product.jpg', '/actor-A.jpg'],
  }, new AbortController().signal)).resolves.toMatchObject({ state: 'failed', code: 'PAVO_IMAGE_UPLOAD' })
  expect((await readFile(h.trace, 'utf8')).trim().split('\n')).toHaveLength(1)
})

it('uploads retrieved source images before dispatch and removes downloaded files after waiting', async () => {
  const h = await fixture(false)
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } }))
  const referenceUrls = ['https://example.com/news/product.jpg', 'https://example.com/news/detail.jpg']
  await h.provider.submit({ operationId: brandString<MediaOperationId>('news-images'), canvasId: parseCanvasId('canvas_test'),
    prompt: '按报道图片剪辑30秒新闻', referenceFiles: [], referenceUrls }, new AbortController().signal)
  const entries = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(entries).toEqual([expect.objectContaining({ command: 'upload', name: 'source-image-1.jpg' }),
    expect.objectContaining({ command: 'upload', name: 'source-image-2.jpg' }), expect.objectContaining({ command: 'run', input: { prompt: [
      { type: 'text', value: '按报道图片剪辑30秒新闻' },
      ...referenceUrls.map((_value, index) => ({ type: 'image', value: `https://media.example/source-image-${index + 1}.jpg`, filename: `source-image-${index + 1}.jpg` })),
    ] } })])
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual', credentials: 'omit' })
  expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  const last = z.object({ file: z.string() }).parse(entries.at(-1))
  await expect(readFile(join(last.file, '..', 'source-image-1.jpg'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(h.provider.submit({ operationId: brandString<MediaOperationId>('bad-news-image'), canvasId: parseCanvasId('canvas_test'),
    prompt: 'invalid', referenceFiles: [], referenceUrls: ['file:///private/photo.jpg'] }, new AbortController().signal)).rejects.toThrow()
})

it.each([
  { response: () => new Response('redirect', { status: 302, headers: { location: 'https://elsewhere.example/x.jpg' } }) },
  { response: () => new Response('<html>no image</html>', { headers: { 'content-type': 'text/html' } }) },
  { response: () => new Response(new Uint8Array(1025), { headers: { 'content-type': 'image/jpeg' } }) },
])('stops failed source-image downloads before upload or generation ($response)', async ({ response }) => {
  const h = await fixture(false)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())
  expect(await h.provider.submit({ operationId: brandString<MediaOperationId>('bad-image'), canvasId: parseCanvasId('canvas_test'),
    prompt: 'news', referenceFiles: [], referenceUrls: ['https://example.com/x.jpg'] }, new AbortController().signal))
    .toMatchObject({ state: 'failed', generated: false, outputs: [] })
  await expect(readFile(h.trace)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('checks the account without pre-checking any generation model', async () => {
  const h = await fixture(false)
  expect(h.provider.modelSelection).toBe('agent')
  expect(await h.provider.preflight(new AbortController().signal)).toBe('account-test')
  await expect(readFile(h.trace, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('sends one product image without model bindings even when a historical submission contains model defaults', async () => {
  const h = await fixture(false)
  await h.provider.submit({ operationId: brandString<MediaOperationId>('single-reference'),
    canvasId: parseCanvasId('canvas_test'), prompt: '高清商品', referenceFiles: ['/product.jpg'] }, new AbortController().signal)
  const result = z.object({ input: z.object({ models: z.null() }) }).parse(JSON.parse((await readFile(h.trace, 'utf8')).trim()))
  expect(result.input.models).toBeNull()
})

it('preserves exact large project ids, strips unrelated query parameters and keeps legacy CLI links when unconfigured', () => {
  const old = 'http://localhost:3000/canvas/900719925474099312?canvas_uuid=canvas_test&project_uuid=cvs_test&token=secret'
  expect(projectLink(old, 'https://test.example')).toBe('https://test.example/canvas/900719925474099312?canvas_uuid=canvas_test&project_uuid=cvs_test')
  expect(projectLink(old, undefined)).toBe(old)
  expect(projectLink(undefined, 'https://test.example')).toBeUndefined()
  expect(() => projectLink('https://example.com/login', 'https://test.example')).toThrow(/unsupported project page/)
})

it('submits an original-cast script without uploading or requiring reference images', async () => {
  const h = await fixture(false)
  await h.provider.submit({ operationId: brandString<MediaOperationId>('original-cast'),
    canvasId: parseCanvasId('canvas_test'), prompt: '阿省、阿醒的生活短剧', referenceFiles: [] }, new AbortController().signal)
  const entries = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(entries).toEqual([expect.objectContaining({ command: 'run', references: false,
    input: { prompt: '阿省、阿醒的生活短剧', models: null } })])
})


it('uploads selected audio after images and sends it as audio, not text or an image', async () => {
  const h = await fixture(false)
  await h.provider.submit({ operationId: brandString<MediaOperationId>('with-bgm'), canvasId: parseCanvasId('canvas_test'),
    prompt: '原生人声加已选配乐', referenceFiles: ['/product.jpg'], audioFiles: ['/library/rap.mp3'] }, new AbortController().signal)
  const entries = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(entries).toEqual([expect.objectContaining({ command: 'upload', name: 'product.jpg' }),
    expect.objectContaining({ command: 'upload', name: 'rap.mp3' }), expect.objectContaining({ command: 'run', input: { prompt: [
      { type: 'text', value: '原生人声加已选配乐' },
      { type: 'image', value: 'https://media.example/product.jpg', filename: 'product.jpg' },
      { type: 'audio', value: 'https://media.example/rap.mp3', filename: 'rap.mp3' },
    ] } })])
})

it('does not silently drop rejected audio or submit generation without it', async () => {
  const h = await fixture(false, true)
  const result = await h.provider.submit({ operationId: brandString<MediaOperationId>('rejected-bgm'), canvasId: parseCanvasId('canvas_test'),
    prompt: '配乐', referenceFiles: [], audioFiles: ['/library/rap.mp3'] }, new AbortController().signal)
  expect(result).toMatchObject({ state: 'failed', generated: false, code: 'PAVO_AUDIO_UPLOAD', outputs: [] })
  const entries = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(entries).toEqual([expect.objectContaining({ command: 'upload', name: 'rap.mp3' })])
})


it('keeps every image above the legacy limit when configured, and rejects excess before uploading', async () => {
  const h = await fixture(false, false, 12)
  const referenceFiles = Array.from({ length: 12 }, (_, i) => `/article-${i}.jpg`)
  const submission = { operationId: brandString<MediaOperationId>('many-news-images'), canvasId: parseCanvasId('canvas_test'),
    prompt: '所有原文图片进入全能参考', referenceFiles }
  expect(await h.provider.submit({ ...submission, referenceFiles: [...referenceFiles, '/extra.jpg'] }, new AbortController().signal))
    .toMatchObject({ state: 'failed', code: 'PAVO_REFERENCE_LIMIT', generated: false })
  await expect(readFile(h.trace, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  await h.provider.submit(submission, new AbortController().signal)
  const entries = (await readFile(h.trace, 'utf8')).trim().split('\n')
    .map(line => z.object({ command: z.string(), name: z.string().optional() }).parse(JSON.parse(line)))
  expect(entries.filter(entry => entry.command === 'upload').map(entry => entry.name)).toEqual(referenceFiles.map(file => file.slice(1)))
  expect(entries.filter(entry => entry.command === 'run')).toHaveLength(1)
})

it('forwards the outer event and exact option IDs in a private temporary file, without another Agent run', async () => {
  const h = await fixture(false)
  const eventId = brandString<MediaReviewId>('event-42')
  const reply = resolveMediaReply({ state: 'needs_input', generated: false, outputs: [], conversationId: '333',
    review: { event_id: eventId, data: { review_type: 'canvas_feedback', details: { review_id: 'wrong-id', questions: [{
      key: 'q1', kind: 'single_choice', required: true, label: '继续', options: [{ value: 'segment_and_compose', label: '分段合成' }],
    }] } } },
  }, eventId, [{ questionKey: 'q1', optionId: 'segment_and_compose' }])
  expect(await h.provider.reply(reply, new AbortController().signal)).toMatchObject({ state: 'running', conversationId: '333' })
  const trace = (await readFile(h.trace, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  const entry = z.object({ file: z.string() }).parse(trace[0])
  expect(trace).toEqual([{ command: 'reply', file: entry.file, conversation: '333',
    input: { review_id: 'event-42', action: 'approve', data: { answers: { q1: 'segment_and_compose' } } } }])
  await expect(readFile(entry.file)).rejects.toMatchObject({ code: 'ENOENT' })
})
