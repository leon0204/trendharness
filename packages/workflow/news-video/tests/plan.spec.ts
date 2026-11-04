/** News plans bind exact timing and source images without reusing drama roles. */
import { expect, it } from 'vitest'
import { briefSchema, productionPrompt, resolvePlan, settingsSchema, subtitleCues } from '../src/plan.ts'
import { articleImage, extractImages } from '../src/images.ts'
import { brief, html, images, page, settings } from './fixture.ts'

it('uses thirty seconds by default and sends source-image editing with continuous narration', () => {
  const plan = resolvePlan(briefSchema.parse(brief), settings, images)
  expect(plan.durationSeconds).toBe(30)
  expect(plan.images).toEqual(images)
  expect(plan).not.toHaveProperty('cast')
  expect(plan).not.toHaveProperty('disclosure')
  expect(subtitleCues(plan).map(cue => [cue.startSeconds, cue.endSeconds])).toEqual([[0, 5], [5, 15], [15, 25], [25, 30]])
  expect(productionPrompt(plan)).not.toMatch(/噜噜|噜妹|seedance/)
  expect(productionPrompt(plan)).toContain('图片 1')
  expect(productionPrompt(plan)).toMatchSnapshot()
})

it('rejects mismatched timing, uncollected images, bad evidence and excessive speech', () => {
  expect(() => resolvePlan({ ...brief, durationSeconds: 45 }, settings, images)).toThrow(/45 秒/)
  expect(() => resolvePlan({ ...brief, durationSeconds: 90 }, settings, images)).toThrow(/20–60/)
  expect(() => resolvePlan(brief, settings, [])).toThrow(/检索/)
  expect(() => resolvePlan({ ...brief, facts: [{ text: '未查到', sourceIndex: 10 }] }, settings, images)).toThrow(/来源/)
  const invalidFact = { ...brief, segments: brief.segments.map(part => ({ ...part, factIndices: [20] })) }
  expect(() => resolvePlan(invalidFact, settings, images)).toThrow(/事实编号/)
  const verbose = { ...brief, segments: brief.segments.map(part => ({ ...part, narration: '字'.repeat(100) })) }
  expect(() => resolvePlan(verbose, settings, images)).toThrow(/过长/)
  expect(() => briefSchema.parse({ ...brief, cast: ['噜噜'] })).toThrow()
  expect(() => settingsSchema.parse({ ...settings, defaultDurationSeconds: 80 })).toThrow()
})

it('keeps presenter narration and visuals in one native-audio request', () => {
  const input = { ...brief, presentation: { mode: 'native-presenter' as const,
    description: '虚构成年女主持人，简洁演播室', openingSeconds: 3 },
  segments: brief.segments.map(part => ({ ...part, visual: '展示新电脑与已公布信息卡' })) }
  const plan = resolvePlan(briefSchema.parse(input), settings, images)
  const prompt = productionPrompt(plan)
  expect(prompt).toContain('generateAudio=true')
  expect(prompt).toContain('同一条视频内部的叙事节奏')
  expect(prompt).toContain('不得另做 TTS 后混音')
  expect(prompt).not.toContain('没有出镜主播')
  expect(prompt).toMatchSnapshot()
  expect(() => resolvePlan({ ...input, segments: brief.segments }, settings, images)).toThrow(/visual/)
  expect(() => resolvePlan({ ...input, presentation: { ...input.presentation, openingSeconds: 6 } }, settings, images)).toThrow(/第一段/)
})

it('extracts actual HTTPS images with source pages and excludes navigation, tracking and duplicates', () => {
  const content = '<title>产品</title><meta property="og:image" content="/hero.jpg"><nav><img src="/nav.jpg"></nav><main><img src="/hero.jpg"><img data-src="//cdn.example.com/second.jpg" alt="第二张"><img src="javascript:alert(1)"><img src="https://u:p@example.com/secret.jpg"><img src="/pixel.png" width="1" height="1"><img src="/logo.svg"></main>'
  const result = extractImages({ url: page, statusCode: 200, body: { kind: 'html', content }, truncated: false }, 3)
  expect(result.map(image => image.url)).toEqual(['https://example.com/hero.jpg', 'https://cdn.example.com/second.jpg'])
  expect(result[1]).toMatchObject({ alt: '第二张', title: '产品', sourceUrl: page })
  expect(extractImages({ url: page, statusCode: 200, body: { kind: 'html', content }, truncated: false }, 1)).toHaveLength(1)
  expect(() => extractImages({ url: page, statusCode: 403, body: { kind: 'html', content: html }, truncated: false }, 6)).toThrow(/网页/)
})

it('attributes a retained article image to the article and applies the page format rule', () => {
  const article = { url: 'https://truthsocial.com/@realDonaldTrump/posts/1', title: 'A statement' }
  const image = articleImage({ ...article, imageUrl: 'https://cdn.example.com/1.jpg' })
  expect(image).toMatchObject({ url: 'https://cdn.example.com/1.jpg', sourceUrl: article.url, title: 'A statement', alt: '' })
  expect(image?.id).toMatch(/^image-[a-f0-9]{24}$/)
  expect(articleImage(article)).toBeUndefined()
  expect(articleImage({ ...article, imageUrl: 'https://cdn.example.com/1.svg?size=1' })).toBeUndefined()
})

it('requires a cover and three factual scenes under the thirty-second editorial profile', () => {
  const configured = { ...settings, videoResolution: 'hd' as const, maxDurationSeconds: 30, sceneCount: 3, requireCover: true }
  const input = { ...brief, cover: { headline: '新电脑发布', visual: '官方产品图居中，深色背景与清晰标题层级' },
    segments: brief.segments.slice(0, 3).map(part => ({ ...part, durationSeconds: 10, visual: '官方产品图配对应事实短标题' })) }
  const plan = resolvePlan(input, configured, images)
  expect(productionPrompt(plan)).toContain('封面单独交付')
  expect(productionPrompt(plan)).toContain('没有出镜主播')
  expect(productionPrompt(plan)).toContain('视频画质目标 hd')
  expect(plan.segments).toHaveLength(3)
  expect(() => resolvePlan({ ...input, durationSeconds: 31 }, configured, images)).toThrow(/10|30/)
  expect(() => resolvePlan(brief, configured, images)).toThrow(/封面/)
  expect(() => resolvePlan({ ...input, segments: brief.segments }, configured, images)).toThrow(/3 个场景/)
  expect(resolvePlan(
    { ...input, presentation: { mode: 'native-presenter', description: '主持人', openingSeconds: 3 } },
    configured, images).presentation?.mode).toBe('native-presenter')
  expect(() => resolvePlan(
    { ...input, segments: input.segments.map(({ visual: _visual, ...part }) => part) },
    configured, images))
    .toThrow(/visual/)
})


it('uses the configured native-audio model without a separate narration generation step', () => {
  const plan = resolvePlan(brief, { ...settings, videoModelPreference: 'seedance-2-0-mini' }, images)
  const prompt = productionPrompt(plan)
  expect(plan.settings.videoModelPreference).toBe('seedance-2-0-mini')
  expect(prompt).toContain('优先使用 seedance-2-0-mini')
  expect(prompt).toContain('generateAudio=true')
  expect(prompt).toContain('不得另做 TTS 后混音')
  expect(prompt).toContain('没有出镜主播')
  expect(prompt).not.toContain('先生成完整旁白')
})
