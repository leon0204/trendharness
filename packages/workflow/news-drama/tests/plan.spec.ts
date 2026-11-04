/** Script validation separates source attribution from fictional performance. */
import { expect, it } from 'vitest'
import { briefSchema, planSchema, productionPrompt, resolvePlan, seriesSchema, subtitleCues } from '../src/plan.ts'
import { brief, series } from './fixture.ts'

it('captures a complete pilot, stable identity, source status and exact subtitle timing', () => {
  const plan = resolvePlan(briefSchema.parse(brief), seriesSchema.parse(series))
  expect(plan.durationSeconds).toBe(40)
  expect(plan.sourceStatus).toBe('not-applicable')
  expect(plan).not.toHaveProperty('disclosure')
  expect(planSchema.parse({ ...plan, disclosure: 'AI生成 · 虚构演绎，非新闻现场' })).toEqual(plan)
  expect(plan.id).toBe(resolvePlan(brief, series).id)
  expect(resolvePlan(brief, { ...series, videoResolution: 'uhd' }).id).not.toBe(plan.id)
  expect(subtitleCues(plan)).toEqual(brief.shots.map((shot, index) => ({
    startSeconds: index * 10, endSeconds: (index + 1) * 10, text: shot.dialogue,
  })))
  expect(productionPrompt(plan)).toMatchSnapshot()
})

it('rejects unsourced news, invalid source references and news claims disguised as fiction', () => {
  expect(() => resolvePlan({ ...brief, mode: 'news-inspired' }, series)).toThrow(/来源/)
  const news = { ...brief, mode: 'news-inspired' as const,
    sources: [{ title: '活动公告', url: 'https://example.com/report', publishedDate: '2026-11-01', excerpt: '活动结束后可取消订阅。' }],
    facts: [{ text: '活动结束后可取消订阅', sourceIndex: 0 }],
    shots: brief.shots.map((shot, index) => ({ ...shot, factIndices: index === 0 ? [0] : [] })),
  }
  expect(resolvePlan(news, series).sourceStatus).toBe('supplied-not-independently-verified')
  expect(() => resolvePlan({ ...news, mode: 'fiction' }, series)).toThrow(/虚构/)
  expect(() => resolvePlan({ ...news, facts: [{ text: '不存在的报道', sourceIndex: 3 }] }, series)).toThrow(/来源/)
  expect(() => resolvePlan({ ...news, shots: brief.shots }, series)).toThrow(/关联/)
  expect(() => briefSchema.parse({ ...news, sources: [{ ...news.sources[0], publishedDate: '昨天' }] })).toThrow()
  expect(() => briefSchema.parse({ ...news, sources: [{ ...news.sources[0], url: 'file:///private/source' }] })).toThrow()
})

it('rejects missing payoffs, unsupported fields, broken fact indices and unperformable timing', () => {
  expect(() => briefSchema.parse({ ...brief, verified: true })).toThrow()
  expect(() => resolvePlan({ ...brief, shots: brief.shots.map(shot => ({ ...shot, beat: 'conflict' })) }, series)).toThrow(/完整结尾/)
  expect(() => resolvePlan({ ...brief, shots: brief.shots.map(shot => ({ ...shot, dialogue: '字'.repeat(51) })) }, series)).toThrow(/最多 50/)
  expect(() => resolvePlan({ ...brief, shots: brief.shots.map(shot => ({ ...shot, durationSeconds: 16 })) }, series)).toThrow(/拆分/)
  expect(() => resolvePlan(brief, { ...series, minDurationSeconds: 45 })).toThrow(/40/)
  expect(() => resolvePlan({ ...brief, shots: brief.shots.map(shot => ({ ...shot, speaker: 'none' })) }, series)).toThrow(/说话者/)
  expect(() => resolvePlan({ ...brief, shots: brief.shots.map(shot => ({ ...shot, factIndices: [99] })) }, series)).toThrow(/不存在/)
  expect(() => seriesSchema.parse({ ...series, cast: [...series.cast].reverse() })).toThrow(/A followed by B/)
})

it('keeps character references in saved identity and rejects relative reference paths', () => {
  const configured = { ...series, requireReferenceImages: true,
    cast: series.cast.map(actor => ({ ...actor, referenceFile: process.cwd() + '/' + actor.id + '.jpg' })) }
  const plan = resolvePlan(brief, seriesSchema.parse(configured))
  expect(plan.series.cast.map(actor => actor.name)).toEqual(['噜噜', '噜妹'])
  expect(plan.id).not.toBe(resolvePlan(brief, series).id)
  expect(productionPrompt(plan)).toContain('不替换为人类或其他角色')
  expect(productionPrompt(resolvePlan(brief, { ...series, requireReferenceImages: true }))).toContain('只可预览剧本')
  expect(() => seriesSchema.parse({ ...configured,
    cast: configured.cast.map(actor => ({ ...actor, referenceFile: 'relative.jpg' })) })).toThrow(/absolute/)
})
