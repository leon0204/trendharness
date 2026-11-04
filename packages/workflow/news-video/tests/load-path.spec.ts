/** Real Loader composition exercises tools, review policy and effect disposal without paid media calls. */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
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
import * as Postprocess from '@deepseek-ai/dsh-media-postprocess'
import Vision from '@deepseek-ai/dsh-llm-vision'
import Attachments from '@deepseek-ai/dsh-attachment-local'
import * as NewsVideo from '../src/index.ts'
import Web from '@deepseek-ai/dsh-web'
import News from '@deepseek-ai/dsh-news-collector'
import { planSchema } from '../src/plan.ts'
import { directorBrief, directorSettings, articleImages, brief, settings, html, page, images } from './fixture.ts'

const factbaseUrl = 'https://rollcall.com/wp-json/factbase/v1/twitter'
const postUrl = (post: number) => `https://truthsocial.com/@realDonaldTrump/posts/${post}`
const screenshot = 'https://media-cdn.rollcall.com/1.jpg'
const factbasePosts = [
  { date: '2026-11-03T19:00:40-05:00', text: 'A statement with a screenshot', image_url: screenshot, post_url: postUrl(1) },
  { date: '2026-11-03T19:10:40-05:00', text: 'A statement without an image', image_url: null, post_url: postUrl(2) },
  { date: '2026-11-03T19:20:40-05:00', text: 'A statement with an animation', image_url: 'https://media-cdn.rollcall.com/3.gif', post_url: postUrl(3) },
]
const newsCollector = { id: 'news', name: 'cordis:news', config: { autoRefresh: false, intervalMinutes: 30, timeZone: 'Asia/Shanghai', maxArticles: 100,
  maxItemsPerFeed: 10, maxContentChars: 1000, maxFeedBytes: 2000000, fetchTimeoutMs: 20000, watchIntervalSeconds: 30,
  postLookbackDays: 3, maxAuthorChecks: 10,
  sources: [{ id: 'trump', kind: 'factbase', name: '特朗普 Truth Social', speaker: '特朗普', url: factbaseUrl, category: '人物发言', enabled: true }] } }

async function fixture(requireConfirmation: boolean, selection: string, configuredSettings = settings, pageHtml = html,
  retainedNews = false, completion?: NewsVideo.Config['completion'], reviewAvailable = false) {
  const directory = await mkdtemp(join(tmpdir(), 'news_video-loader-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(Subprocess)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: directory })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(UserQuestions)
  await ctx.plugin(Web)
  const fetched: string[] = []
  ctx.effect(() => ctx.web.registerFetchProvider({ id: 'fixture', available: () => true, fetch: async ({ url }) => {
    fetched.push(url)
    if (url === factbaseUrl) return { url, statusCode: 200, body: { kind: 'text', content: JSON.stringify({ data: factbasePosts }) }, truncated: false }
    if (url.startsWith('https://truthsocial.com/')) return { url, statusCode: 403, body: { kind: 'html', content: 'Forbidden' }, truncated: false }
    return { url: page, statusCode: 200, body: { kind: 'html', content: pageHtml }, truncated: false }
  } }))
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.news_video = NewsVideo
  ctx.loader.builtins.media = MediaPavo
  ctx.loader.builtins.news = News
  ctx.loader.builtins.postprocess = Postprocess
  ctx.loader.builtins.vision = Vision
  ctx.loader.builtins.attachments = Attachments
  const path = join(directory, 'cordis.yml')
  await writeFile(path, JSON.stringify([
    { id: 'media', name: 'cordis:media', config: { executable: 'pavo', cwd: directory, environment: 'test',
      apiUrl: 'https://example.com/api', webUrl: 'https://example.com', waitSeconds: 1, timeoutMs: 2000, graceMs: 100, maxOutputBytes: 1048576 } },
    { id: 'news_video', name: 'cordis:news_video', config: { settings: configuredSettings, requireConfirmation, completion, maxImagePages: 4, maxImagesPerPage: 6, imageFetchTimeoutMs: 1000, allowedTools: ['news_video_catalog', 'news_video_images', 'news_video_plan', 'news_video_media'] } },
    ...retainedNews ? [newsCollector] : [],
    ...reviewAvailable ? [
      { id: 'postprocess', name: 'cordis:postprocess', config: { outputRoot: directory, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe',
        allowedDownloadHosts: ['example.com'], maxVideoBytes: 10000000, maxDurationSeconds: 60, timeoutMs: 30000,
        graceMs: 1000, maxOutputBytes: 100000, fontName: 'Arial', fontSizeRatio: 0.05, bottomMarginRatio: 0.1,
        maxCharsPerLine: 16, maxLines: 2, crf: 18, preset: 'fast' } },
      { id: 'attachments', name: 'cordis:attachments', config: { dshHome: directory } },
      { id: 'vision', name: 'cordis:vision', config: { routes: [{ name: 'test', provider: 'test', model: 'test', enabled: true }],
        fallback: false, timeoutMs: 1000, maxTokens: 1024, retryableCodes: [] } },
    ] : [],
  ]))
  const includeId = await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const agent = await harness.create(SessionId('news_video-loader-test'))
  const preflight = vi.spyOn(ctx.pavoMedia, 'preflight').mockResolvedValue('account-test')
  const create = vi.spyOn(ctx.pavoMedia, 'createCanvas').mockResolvedValue({ canvasId: brandString<MediaPavo.MediaCanvasId>('canvas_test') })
  const submit = vi.spyOn(ctx.pavoMedia, 'submit').mockResolvedValue({ state: 'running', generated: false, outputs: [] })
  const ask = vi.fn(async (request: Parameters<typeof ctx.userQuestions.ask>[0]) => {
    expect(preflight).not.toHaveBeenCalled()
    expect(request.questions[0]?.detail).not.toContain('非新闻现场')
    expect(request.questions[0]?.intent).toMatchObject({ kind: 'plan-review', approve: '确认并生成' })
    return { answers: [{ id: 'news_video-generation', selected: [selection] }] }
  })
  ctx.on('user-questions/request', ask)
  let ordinal = 0
  const execute = (name: string, args: object) => ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{
    type: 'tool-call', id: ToolCallId(`call-${++ordinal}`), name, arguments: JSON.stringify(args),
  }] })
  const call = async (name: string, args: object) => {
    const result = await execute(name, args)
    expect(result.results[0]?.result.isError, JSON.stringify(result)).toBe(false)
    const block = result.results[0]?.result.content.find(item => item.type === 'text')
    if (block?.type !== 'text') throw new Error('Missing tool result text')
    const value: unknown = JSON.parse(block.text)
    return value
  }
  return { ctx, directory, preflight, create, submit, ask, call, execute, fetched,
    entry: ctx.loader.resolve(includeId).subtree!.resolve('news_video'),
    mediaEntry: ctx.loader.resolve(includeId).subtree!.resolve('media') }
}

it.each([
  { required: true, selection: '确认并生成', submits: 1, asks: 1 },
  { required: true, selection: '继续修改', submits: 0, asks: 1 },
  { required: false, selection: '继续修改', submits: 1, asks: 0 },
])('loads the plugin and enforces generation review ($required/$selection)', async (scenario) => {
  const h = await fixture(scenario.required, scenario.selection)
  const catalog = z.object({ settings: z.object({ defaultDurationSeconds: z.number() }) }).parse(await h.call('news_video_catalog', {}))
  expect(catalog.settings.defaultDurationSeconds).toBe(30)
  expect(await h.call('news_video_images', { page_urls: [page] })).toMatchObject({ images })
  const result = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  const preview = z.object({ state: z.literal('preview'), productionPrompt: z.string() }).parse(await h.call('news_video_media', { action: 'preview', plan_id: result.plan.id }))
  expect(preview.productionPrompt).toContain(brief.segments[0]!.narration)
  expect(h.preflight).not.toHaveBeenCalled()
  await h.call('news_video_media', { action: 'generate', plan_id: result.plan.id })
  expect(h.ask).toHaveBeenCalledTimes(scenario.asks)
  expect(h.submit).toHaveBeenCalledTimes(scenario.submits)
  expect(h.create).toHaveBeenCalledTimes(scenario.submits)
  if (scenario.submits) {
    expect(h.submit.mock.calls[0]?.[0]).toMatchObject({
      prompt: preview.productionPrompt, referenceFiles: [], referenceUrls: images.map(image => image.url),
    })
    expect(preview.productionPrompt).not.toMatch(/噜噜|噜妹/)
  }
  await h.entry.fiber!.dispose()
  expect(h.ctx.tools.get('news_video_catalog')).toBeUndefined()
  expect(h.ctx.tools.get('news_video_plan')).toBeUndefined()
  expect(h.ctx.tools.get('news_video_images')).toBeUndefined()
  expect(h.ctx.tools.get('news_video_media')).toBeUndefined()
  await h.mediaEntry.fiber!.dispose()
  expect(h.ctx.get('pavoMedia')).toBeUndefined()
})

it.each([false, true])('uses the current review policy for a rejected operation: required=%s', async (required) => {
  const h = await fixture(false, '确认并生成')
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  h.submit.mockResolvedValueOnce({ state: 'failed', generated: false, outputs: [], code: '000101' })
  const failed = z.object({ operationId: z.string(), retryAllowed: z.literal(true) }).parse(
    await h.call('news_video_media', { action: 'generate', plan_id: plan.id }))
  expect(h.ask).not.toHaveBeenCalled()
  await h.entry.update({ config: { ...z.record(z.string(), z.unknown()).parse(h.entry.options.config), requireConfirmation: required } })
  await h.ctx.loader.await()
  h.preflight.mockClear()
  expect(await h.call('news_video_media', { action: 'retry', plan_id: plan.id, previous_operation_id: failed.operationId }))
    .toMatchObject({ state: 'running', retryAllowed: false })
  expect(h.ask).toHaveBeenCalledTimes(required ? 1 : 0)
  expect(h.submit).toHaveBeenCalledTimes(2)
  expect(h.create).toHaveBeenCalledTimes(1)
})

it.each([true, false])('applies a review-policy change to an existing plan without remounting: required=%s', async (required) => {
  const h = await fixture(!required, '继续修改')
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  const fiber = h.entry.fiber
  await h.entry.update({ config: { ...z.record(z.string(), z.unknown()).parse(h.entry.options.config), requireConfirmation: required } })
  await h.ctx.loader.await()
  expect(h.entry.fiber).toBe(fiber)
  expect(await h.call('news_video_catalog', {})).toMatchObject({ requireConfirmation: required })
  expect(await h.call('news_video_media', { action: 'preview', plan_id: plan.id })).toMatchObject({ requireConfirmation: required })
  expect(h.preflight).not.toHaveBeenCalled()
  await h.call('news_video_media', { action: 'generate', plan_id: plan.id })
  expect(h.ask).toHaveBeenCalledTimes(required ? 1 : 0)
  expect(h.submit).toHaveBeenCalledTimes(required ? 0 : 1)
})

it('forwards an answered provider choice card through the loaded tool without another generation or confirmation', async () => {
  const h = await fixture(false, '继续修改')
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  h.submit.mockResolvedValue({ state: 'needs_input', generated: false, outputs: [], conversationId: '333',
    review: { event_id: 'evt_choice', data: { review_type: 'canvas_feedback', details: { review_id: 'business-id',
      authority: { internalData: 'not repeated in model context' }, questions: [{ key: 'how_to_continue', kind: 'single_choice',
        label: '请选择继续方式', required: true, options: [{ value: 'segment_and_compose', label: '分段生成＋合成' }],
      }] } } },
  })
  const pending = await h.call('news_video_media', { action: 'generate', plan_id: plan.id })
  expect(pending).toMatchObject({ state: 'needs_input', review: { supported: true, eventId: 'evt_choice' } })
  expect(z.object({ nextAction: z.string() }).parse(pending).nextAction).toContain('call reply')
  expect(JSON.stringify(pending)).not.toMatch(/authority|business-id/)
  const reply = vi.spyOn(h.ctx.pavoMedia, 'reply').mockResolvedValue({ state: 'running', generated: false, outputs: [] })
  const args = { action: 'reply', plan_id: plan.id, review_event_id: 'evt_choice',
    answers: [{ questionKey: 'how_to_continue', optionId: 'segment_and_compose' }] }
  const result = await h.call('news_video_media', args)
  expect(result).toMatchObject({ state: 'running' })
  expect(z.object({ operationId: z.string() }).parse(result).operationId).toMatch(/^review-/)
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ reviewId: 'evt_choice', conversationId: '333', answers: args.answers }), expect.any(AbortSignal))
  expect(await h.call('news_video_media', args)).toEqual(result)
  expect(reply).toHaveBeenCalledTimes(1)
  expect(h.submit).toHaveBeenCalledTimes(1)
  expect(h.create).toHaveBeenCalledTimes(1)
  expect(h.ask).not.toHaveBeenCalled()
})


it('reports a terminal turn and only starts its explicit follow-up once in the same conversation', async () => {
  const h = await fixture(false, '继续修改')
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  h.submit.mockResolvedValue({ state: 'planned', generated: false, outputs: [], conversationId: '333', message: 'Turn time limit reached' })
  const original = z.object({ operationId: z.string() }).parse(await h.call('news_video_media', { action: 'generate', plan_id: plan.id }))
  const status = await h.call('news_video_media', { action: 'status', plan_id: plan.id })
  expect(status).toMatchObject({ state: 'planned', message: 'Turn time limit reached', continuationAllowed: true })
  expect(z.object({ nextAction: z.string() }).parse(status).nextAction).toContain('stop polling')
  const followup = vi.spyOn(h.ctx.pavoMedia, 'continue').mockResolvedValue({ state: 'running', generated: false, outputs: [], conversationId: '333' })
  const args = { action: 'continue', plan_id: plan.id, previous_operation_id: original.operationId,
    continuation_prompt: 'Check existing tasks and continue the confirmed plan.' }
  const result = await h.call('news_video_media', args)
  expect(result).toMatchObject({ state: 'running' })
  expect(z.object({ operationId: z.string() }).parse(result).operationId).toMatch(/^newsFollowup-/)
  expect(await h.call('news_video_media', args)).toEqual(result)
  expect(followup).toHaveBeenCalledTimes(1)
  expect(followup).toHaveBeenCalledWith(expect.objectContaining({ conversationId: '333', prompt: args.continuation_prompt }), expect.any(AbortSignal))
  expect(h.submit).toHaveBeenCalledTimes(1)
  expect(h.create).toHaveBeenCalledTimes(1)
})

it('passes the fixed portrait and every original news image in the previewed attachment order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'news-portrait-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const portrait = join(directory, 'presenter.png')
  await writeFile(portrait, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRF8AAAAASUVORK5CYII=', 'base64'))
  const configured = { ...directorSettings, director: { ...directorSettings.director!, presenterReferenceFile: portrait } }
  const pageHtml = `<article>${articleImages.map(image => `<img src="${image.url}" alt="${image.alt}">`).join('')}</article>`
  const h = await fixture(false, '继续修改', configured, pageHtml)
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', directorBrief))
  const preview = z.object({ productionPrompt: z.string() }).parse(await h.call('news_video_media', { action: 'preview', plan_id: plan.id }))
  await h.call('news_video_media', { action: 'generate', plan_id: plan.id })
  expect(h.submit.mock.calls[0]?.[0]).toMatchObject({ prompt: preview.productionPrompt,
    referenceFiles: [portrait], referenceUrls: articleImages.map(image => image.url) })
  expect(h.ask).not.toHaveBeenCalled()
  expect(preview.productionPrompt).toContain('输入图片 6')
})

const candidates = z.object({ state: z.string(), images: z.array(z.object({ id: z.string() }).loose()),
  errors: z.array(z.object({}).loose()) })

async function retainedPosts(configured = settings) {
  const h = await fixture(false, '继续修改', configured, html, true)
  await h.ctx.news.refresh()
  const { rows } = await h.ctx.news.list({ day: 'all', sourceId: '', category: '', search: '', offset: 0, limit: 20 })
  const idOf = (post: number) => {
    const row = rows.find(item => item.url === postUrl(post))
    if (!row) throw new Error(`Post ${post} was not collected`)
    return row.id
  }
  return { h, idOf }
}

const postBrief = (imageId: string) => ({ ...brief,
  sources: [{ title: '特朗普 Truth Social', url: postUrl(1), publishedDate: '2026-11-03', excerpt: 'A statement with a screenshot' }],
  segments: brief.segments.map(part => ({ ...part, imageId })) })

it('plans and submits the image a retained Factba.se post carries when its post page refuses automated requests', async () => {
  const { h, idOf } = await retainedPosts()
  const found = candidates.parse(await h.call('news_video_images', { page_urls: [postUrl(1)], article_ids: [idOf(1)] }))
  expect(found).toMatchObject({ state: 'candidates', errors: [{ page: postUrl(1), code: 'IMAGE_PAGE_FAILED' }],
    images: [{ url: screenshot, sourceUrl: postUrl(1), title: 'A statement with a screenshot', alt: '' }] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', postBrief(found.images[0]!.id)))
  expect(plan.images).toEqual(found.images)
  await h.call('news_video_media', { action: 'generate', plan_id: plan.id })
  expect(h.submit.mock.calls[0]?.[0]).toMatchObject({ referenceUrls: [screenshot] })
})

it('registers a retained image without fetching its article page and keeps one candidate per image', async () => {
  const { h, idOf } = await retainedPosts()
  h.fetched.length = 0
  expect(await h.call('news_video_images', { page_urls: [], article_ids: [idOf(1), idOf(1)] }))
    .toMatchObject({ state: 'candidates', errors: [], images: [{ url: screenshot }] })
  expect(h.fetched).toEqual([])
  const fromPages = candidates.parse(await h.call('news_video_images', { page_urls: [page, page] }))
  expect(fromPages.images).toHaveLength(1)
})

it('requires a director plan to account for a retained image from a cited article', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'news-retained-portrait-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const portrait = join(directory, 'presenter.png')
  await writeFile(portrait, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRF8AAAAASUVORK5CYII=', 'base64'))
  const director = { ...directorSettings.director!, presenterReferenceFile: portrait }
  const { h, idOf } = await retainedPosts({ ...directorSettings, director })
  const imageId = candidates.parse(await h.call('news_video_images', { page_urls: [], article_ids: [idOf(1)] })).images[0]!.id
  const input = { ...directorBrief, sources: postBrief(imageId).sources,
    reportImages: [{ imageId, reason: '帖子截图展示发言原文', factIndices: [0] }],
    segments: directorBrief.segments.map(part => ({ ...part, imageId })) }
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', input))
  expect(plan.images.map(image => image.url)).toEqual([screenshot])
  const { result } = (await h.execute('news_video_plan', { ...input, reportImages: undefined })).results[0]!
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain(imageId)
})

it('reports each unavailable or imageless article while returning the remaining candidates', async () => {
  const { h, idOf } = await retainedPosts()
  expect(await h.call('news_video_images', { page_urls: [page], article_ids: ['news-missing', idOf(2), idOf(3), idOf(1)] })).toMatchObject({
    state: 'candidates',
    images: [{ url: screenshot, sourceUrl: postUrl(1) }, ...images],
    errors: [
      { article: 'news-missing', code: 'ARTICLE_UNAVAILABLE' },
      { article: idOf(2), code: 'ARTICLE_NO_IMAGE' },
      { article: idOf(3), code: 'ARTICLE_NO_IMAGE' },
    ],
  })
  expect(await h.call('news_video_images', { page_urls: [], article_ids: ['news-missing'] })).toMatchObject({ state: 'no_images', images: [] })
})

it('rejects a lookup without sources and article IDs when no news library is mounted', async () => {
  const h = await fixture(false, '继续修改')
  for (const [args, message] of [
    [{ page_urls: [] }, '请提供新闻原文地址'],
    [{ page_urls: [page], article_ids: ['news-any'] }, '新闻库未启用'],
  ] as const) {
    const { result } = (await h.execute('news_video_images', args)).results[0]!
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(message)
  }
  expect(h.fetched).toEqual([])
})


it('automatically waits after an unconfirmed generate and returns links even when inspection services are unavailable', async () => {
  const h = await fixture(false, '继续修改', settings, html, false, {
    waitTimeoutMs: 3000, pollIntervalMs: 1000, maxVideos: 2, frameCount: 3, frameMaxWidth: 720, durationToleranceSeconds: 0.75,
  })
  const resume = vi.spyOn(h.ctx.pavoMedia, 'resume').mockResolvedValue({ state: 'generated', generated: true,
    projectUrl: 'https://example.com/canvas/123', outputs: [{ url: 'https://example.com/video.mp4', mimeType: 'video/mp4' }] })
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  expect(await h.call('news_video_media', { action: 'generate', plan_id: plan.id })).toMatchObject({
    state: 'generated', projectUrl: 'https://example.com/canvas/123', quality: [{ videoUrl: 'https://example.com/video.mp4', status: 'incomplete' }],
  })
  expect(h.ask).not.toHaveBeenCalled()
  expect(h.submit).toHaveBeenCalledTimes(1)
  expect(resume).toHaveBeenCalledTimes(1)
})


it('returns observed subtitle errors with evidence instead of declaring a generated video ready', async () => {
  const h = await fixture(false, '继续修改', settings, html, false, {
    waitTimeoutMs: 3000, pollIntervalMs: 1000, maxVideos: 2, frameCount: 3, frameMaxWidth: 720, durationToleranceSeconds: 0.75,
  }, true)
  const frame = join(h.directory, 'frame.png')
  await writeFile(frame, await readFile(new URL('./fixtures/review.jpg', import.meta.url)))
  vi.spyOn(h.ctx.mediaPostprocess, 'inspect').mockResolvedValue({ videoFile: '/evidence/video.mp4', manifestFile: '/evidence/manifest.json',
    sha256: 'hash', width: 1080, height: 1920, durationSeconds: 30, hasAudio: true, decoded: true, frames: [{ seconds: 4.5, file: frame }] })
  const read = vi.spyOn(h.ctx.visionReader, 'read').mockResolvedValue({ text: JSON.stringify({ subtitles: 'visible',
    subtitleText: '800GPps', newsVisual: 'visible', issues: ['字幕把 800Gbps 写成 800GPps'] }), provider: 'test', model: 'test', attempts: [] })
  h.submit.mockResolvedValue({ state: 'generated', generated: true, projectUrl: 'https://example.com/canvas/123',
    outputs: [{ url: 'https://example.com/video.mp4', mimeType: 'video/mp4' }] })
  await h.call('news_video_images', { page_urls: [page] })
  const { plan } = z.object({ plan: planSchema }).parse(await h.call('news_video_plan', brief))
  expect(await h.call('news_video_media', { action: 'generate', plan_id: plan.id })).toMatchObject({ deliveryState: 'needs_review',
    qualityReviewed: true, quality: [{ status: 'issues', issues: ['4.50 秒：字幕把 800Gbps 写成 800GPps'],
      evidence: { frames: [{ observation: { subtitleText: '800GPps' } }] } }] })
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.[2]).toContain('检查新闻视频 4.50 秒处的实际帧')
  await h.call('news_video_media', { action: 'resume', plan_id: plan.id })
  expect(read).toHaveBeenCalledTimes(1)
  expect(h.submit).toHaveBeenCalledTimes(1)
})
