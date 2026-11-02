/** Exercise ordered uploads, one Agent dispatch and project links through real bounded subprocesses. */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { PavoCanvasProvider, projectLink } from '../src/pavo.ts'
import { parseCanvasId, type MediaOperationId } from '../src/media.ts'
import { quality } from './creative-fixture.ts'

async function fixture(rejectPhoto: boolean) {
  const directory = await mkdtemp(join(tmpdir(), 'pavo-reference-test-'))
  const script = join(directory, 'cli.mjs')
  const trace = join(directory, 'trace.jsonl')
  await writeFile(script, `
import { readFileSync, appendFileSync } from 'node:fs';
import { basename } from 'node:path';
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
let data;
if (args[0] === 'account') {
  data = { user_info: { id: 'account-test' } };
} else if (args[0] === 'model') {
  throw new Error('Canvas Agent must choose models; Harness must not query model capabilities');
} else if (args[0] === 'file') {
  const name = basename(value('--path'));
  data = { public_url: 'https://media.example/' + name, content_type: 'image/jpeg', moderation_status: ${rejectPhoto} ? 'error' : 'passed' };
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({command:'upload', name, home:process.env.PAVO_HOME, api:value('--api-url'), environment:value('--env')}) + '\\n');
} else {
  const input = args.includes('--input-json') ? JSON.parse(readFileSync(value('--input-json'), 'utf8')) : { prompt: value('--prompt'), models: args.includes('--model') ? value('--model') : null };
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({command:'run', input, file:value('--input-json')}) + '\\n');
  data = {operation_id:value('--operation-id'), state:'completed', generated:false, project_url:'http://localhost:3000/canvas/123?canvas_uuid=canvas_test&project_uuid=cvs_test'};
}
process.stdout.write(JSON.stringify({ok:true,data}));
`)
  const ctx = new Context()
  await ctx.plugin(Subprocess)
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'resolveExecutable').mockResolvedValue(process.execPath)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec, argv: [process.execPath, script, ...spec.argv.slice(1)] }))
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }) })
  const provider = new PavoCanvasProvider(ctx.subprocess, {
    executable: 'pavo-fixture', cwd: directory, home: join(directory, 'cn-store'),
    environment: 'testcn', apiUrl: 'https://api.example/api', webUrl: 'http://localhost:3000',
    projectWebUrl: 'https://test.example', waitSeconds: 1, timeoutMs: 5000, graceMs: 100, maxOutputBytes: 10000,
  }, { processPathFromHostPath: path => path })
  return { provider, trace, directory }
}

it('uploads each role once, sends one ordered input document and removes the temporary document', async () => {
  const h = await fixture(false)
  const result = await h.provider.submit({
    quality, operationId: brandString<MediaOperationId>('reference-test'), canvasId: parseCanvasId('canvas_test'),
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

it('stops before Agent dispatch when image inspection returns error', async () => {
  const h = await fixture(true)
  await expect(h.provider.submit({
    quality, operationId: brandString<MediaOperationId>('reference-test'), canvasId: parseCanvasId('canvas_test'),
    prompt: 'test', referenceFiles: ['/product.jpg', '/actor-A.jpg'],
  }, new AbortController().signal)).rejects.toMatchObject({ code: 'PAVO_IMAGE_UPLOAD' })
  expect((await readFile(h.trace, 'utf8')).trim().split('\n')).toHaveLength(1)
})

it('checks the account without pre-checking any generation model', async () => {
  const h = await fixture(false)
  expect(h.provider.modelSelection).toBe('agent')
  expect(await h.provider.preflight(new AbortController().signal)).toBe('account-test')
  await expect(readFile(h.trace, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('sends one product image without model bindings even when a historical submission contains model defaults', async () => {
  const h = await fixture(false)
  await h.provider.submit({ quality, operationId: brandString<MediaOperationId>('single-reference'),
    canvasId: parseCanvasId('canvas_test'), prompt: '高清商品', referenceFiles: ['/product.jpg'] }, new AbortController().signal)
  const result = z.object({ input: z.object({ models: z.null() }) }).parse(JSON.parse((await readFile(h.trace, 'utf8')).trim()))
  expect(result.input.models).toBeNull()
})

it('preserves exact large project ids, strips unrelated query parameters and keeps legacy CLI links when unconfigured', () => {
  const old = 'http://localhost:3000/canvas/374728465150441152?canvas_uuid=canvas_test&project_uuid=cvs_test&token=secret'
  expect(projectLink(old, 'https://test.example')).toBe('https://test.example/canvas/374728465150441152?canvas_uuid=canvas_test&project_uuid=cvs_test')
  expect(projectLink(old, undefined)).toBe(old)
  expect(projectLink(undefined, 'https://test.example')).toBeUndefined()
  expect(() => projectLink('https://example.com/login', 'https://test.example')).toThrow(/unsupported project page/)
})
