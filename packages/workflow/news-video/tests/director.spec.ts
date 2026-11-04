/** Director plans retain all article images, exact dialogue and a speech-free ending. */
import { expect, it } from 'vitest'
import { planSchema, productionPrompt, resolvePlan, subtitleCues } from '../src/plan.ts'
import { directorSettingsSchema } from '../src/director.ts'
import { articleImages, directorBrief, directorSettings, brief, settings, images } from './fixture.ts'

const portrait = { file: '/configured/presenter.png', sha256: 'a'.repeat(64) }

it('compiles five article images, fixed presenter and required transitions into one native-audio request', () => {
  const plan = resolvePlan(directorBrief, directorSettings, articleImages, portrait)
  if (plan.version !== 2 || !plan.director) throw new Error('Missing captured director')
  expect(plan.images).toEqual(articleImages)
  expect(plan.director.cards.flatMap(card => card.imageIndices)).toEqual([1, 2, 3, 4, 5])
  expect(plan.director).toMatchObject({ posterEnterSeconds: 2, posterFullSeconds: 3,
    posterReturnSeconds: 9, presenterFullSeconds: 10, speechEndSeconds: 14 })
  expect(subtitleCues(plan).at(-1)?.endSeconds).toBe(14)
  const prompt = productionPrompt(plan)
  expect(prompt).toContain('全能参考')
  expect(prompt).toContain('新闻资料图 5（输入图片 6）')
  expect(prompt).toContain('14–15 秒：稳定收尾')
  expect(prompt).not.toMatch(/没有出镜主播|仅开头|封面可用于首场景/)
  expect(prompt).toContain('不得另做 TTS 后混音')
  for (const part of directorBrief.segments) expect(prompt).toContain(`“${part.narration}”`)
  expect(prompt).toMatchSnapshot()
  expect(planSchema.parse(plan)).toEqual(plan)
})

it('rejects missing delivery, omitted images, unrelated image timing and impossible display time', () => {
  expect(() => resolvePlan({ ...directorBrief, performance: undefined }, directorSettings, articleImages, portrait)).toThrow(/performance/)
  expect(() => resolvePlan(
    { ...directorBrief, segments: directorBrief.segments.map(part => ({ ...part, delivery: undefined })) },
    directorSettings, articleImages, portrait))
    .toThrow(/delivery/)
  expect(() => resolvePlan(
    { ...directorBrief, reportImages: directorBrief.reportImages!.slice(1) },
    directorSettings, articleImages, portrait))
    .toThrow(/逐一/)
  expect(() => resolvePlan(
    { ...directorBrief, reportImages: directorBrief.reportImages!.map(part => ({ ...part, factIndices: [1] })) },
    directorSettings, articleImages, portrait))
    .toThrow(/口播事实不对应/)
  expect(() => resolvePlan(
    directorBrief, { ...directorSettings, director: { ...directorSettings.director!, minImageHoldSeconds: 3 } }, articleImages, portrait))
    .toThrow(/无法逐组清楚展示/)
  expect(() => resolvePlan(directorBrief, directorSettings, articleImages)).toThrow(/主播照片/)
  expect(() => directorSettingsSchema.parse({ ...directorSettings.director, posterReturnRatio: 0.1 })).toThrow(/ordered/)
})

it('counts speech against the reserved ending and preserves the complete opinion line', () => {
  const last = directorBrief.segments.at(-1)!
  expect(() => resolvePlan({ ...directorBrief, segments: [...directorBrief.segments.slice(0, -1),
    { ...last, narration: '字'.repeat(31) }] }, directorSettings, articleImages, portrait)).toThrow(/过长/)
  const plan = resolvePlan(directorBrief, directorSettings, articleImages, portrait)
  expect(subtitleCues(plan).at(-1)?.text).toBe(last.narration)
  expect(subtitleCues(plan).some(cue => cue.text.includes(last.delivery!))).toBe(false)
})

it('requires a reason for each unused article image and rejects contradictory exclusions', () => {
  const reportImages = directorBrief.reportImages!.slice(0, 3)
  const reduced = { ...directorBrief, reportImages }
  expect(() => resolvePlan(reduced, directorSettings, articleImages, portrait)).toThrow(/尚未处理/)
  const excludedImages = articleImages.slice(3).map(image => ({ imageId: image.id, reason: '与已采用的产品全貌图重复' }))
  const plan = resolvePlan({ ...reduced, excludedImages }, directorSettings, articleImages, portrait)
  expect(plan.images).toEqual(articleImages.slice(0, 3))
  expect(planSchema.parse(plan)).toMatchObject({ excludedImages })
  expect(() => resolvePlan({ ...directorBrief, excludedImages }, directorSettings, articleImages, portrait)).toThrow(/同时/)
  expect(() => resolvePlan(
    { ...reduced, excludedImages: [...excludedImages, excludedImages[0]!] },
    directorSettings, articleImages, portrait))
    .toThrow(/只列一次/)
  expect(() => resolvePlan(
    { ...reduced, excludedImages: [{ imageId: images[0]!.id, reason: '无关图片' }] },
    directorSettings, articleImages, portrait))
    .toThrow(/尚未检索/)
})

it('reads legacy V1 plans without adding a director or changing their saved content', () => {
  const current = resolvePlan(brief, settings, images)
  const legacy = { ...current, version: 1 }
  const parsed = planSchema.parse(legacy)
  expect(parsed).toEqual(legacy)
  expect(productionPrompt(parsed)).not.toContain('【强制画面编排')
  expect(() => planSchema.parse({ ...current, version: 3 })).toThrow()
})
