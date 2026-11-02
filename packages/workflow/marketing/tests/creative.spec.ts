/** Directed timelines reject unrenderable source ranges before a provider can run. */
import { expect, it } from 'vitest'
import { briefSchema, planSchema, resolvePlan, renderProductionPrompt } from '../src/plan.ts'
import { creativeCatalog } from '../src/creative.ts'
import { generationPreview, renderGenerationReview } from '../src/review.ts'
import { directedBrief, quality } from './creative-fixture.ts'
import { qualitySchema, renderQuality } from '../src/quality.ts'

const limits = { defaultDurationSeconds: 30, minShotSeconds: 2, maxShotSeconds: 8, maxSpeechCharsPerSecond: 5, quality }

it('captures configured quality when the request only supplies a product and preserves it after defaults change', () => {
  const config = structuredClone(limits)
  const plan = resolvePlan(directedBrief, config, 'explicit')
  config.quality.videoResolution = 'uhd'
  config.quality.exportResolution = 'uhd'
  expect(plan.quality).toEqual(quality)
  expect(resolvePlan(directedBrief, config, 'explicit').id).not.toBe(plan.id)
  const overridden = resolvePlan({ ...directedBrief, quality: config.quality }, limits, 'explicit')
  expect(overridden.quality?.videoResolution).toBe('uhd')
  expect(renderProductionPrompt(plan, 'explicit')).toContain('1080×1920')
  expect(renderProductionPrompt(plan, 'explicit')).toContain('resolution=fhd')
  expect(renderProductionPrompt(plan, 'explicit')).toContain('seedance-2-0')
  const { quality: _quality, ...historical } = plan
  expect(planSchema.parse(historical)).toEqual(historical)
  expect(qualitySchema.safeParse({ ...quality, exportResolution: 'hd' }).success).toBe(false)
  expect(qualitySchema.safeParse({ ...quality, videoModel: 'auto' }).success).toBe(false)
})

it('retains continuous narration across variable edit boundaries and freezes selected catalog entries', () => {
  const plan = resolvePlan(briefSchema.parse(directedBrief), limits, 'explicit')
  expect(planSchema.parse(plan)).toEqual(plan)
  expect(plan.version).toBe(2)
  if (plan.version !== 2) throw new Error('Expected directed plan')
  expect(plan.shots.map(shot => shot.durationSeconds)).toEqual([2, 4, 3, 3])
  expect(plan.creative.clips).toHaveLength(2)
  expect(plan.creative.narration[0]!.endSeconds).toBe(7)
  expect(plan.creative.hook).toEqual(creativeCatalog.hooks[0])
  expect(plan.creative.hook).not.toBe(creativeCatalog.hooks[0])
  expect(renderProductionPrompt(plan, 'explicit')).not.toContain('每个镜头独立生成')
  expect(renderProductionPrompt(plan, 'explicit')).toContain('每个只生成一次')
  expect(renderProductionPrompt(plan, 'explicit')).not.toContain('模拟双人自然聊天')
  expect(plan.references.find(ref => ref.id === 'scene-master')?.purpose).not.toContain('A 固定')
  const revised = structuredClone(directedBrief)
  revised.creative!.sound.voice = '自然男声旁白'
  expect(resolvePlan(revised, limits, 'explicit').id).not.toBe(plan.id)
})

it('renders shared source ranges and verbatim narration without exporting internal plan fields', () => {
  const plan = resolvePlan(directedBrief, limits, 'explicit')
  const saved = structuredClone(plan)
  const prompt = renderProductionPrompt(plan, 'explicit')
  expect(prompt).toContain('12 秒、9:16 竖屏')
  expect(prompt).toContain('素材片段（共 2 个，每个只生成一次')
  expect(prompt).toContain('2–6 秒｜杯身：从液面退回杯身（取片段 1 的 2–6 秒）')
  expect(prompt).toContain('9–12 秒｜定格：稳定展示（取片段 2 的 3–6 秒）')
  expect(prompt).toContain('0–7 秒：“先看看杯中的细节，再看看完整包装。”')
  expect(prompt).toContain('8–12 秒：“具体信息以商品页为准。”')
  expect(prompt).toContain('开始状态：杯在桌上\n结束状态：右手伸向杯子')
  expect(prompt).toContain('旁白音色为自然女声旁白；环境音为轻微杯子接触声；配乐为低音量轻音乐')
  expect(prompt).toContain('来源：测试海报；素材显示，尚未核实')
  expect(prompt).toContain('未确定的信息：配方和现价')
  expect(prompt).toContain('需要用户确认时展示确认卡并等待')
  for (const internal of [JSON.stringify(plan), plan.id, 'templateVersion', 'creative.clips', 'clipId', 'sourceStartSeconds', 'confirmed=false']) {
    expect(prompt).not.toContain(internal)
  }
  expect(plan).toEqual(saved)
})

it.each(['range', 'duration', 'overlap', 'speech', 'clip-id', 'hook', 'duplicate-highlight', 'unused-clip', 'numeric-state'])(
  'rejects invalid directed input: %s', (kind) => {
    const brief = structuredClone(directedBrief)
    const creative = brief.creative!
    if (kind === 'range') creative.edits[0]!.sourceStartSeconds = 5
    if (kind === 'duration') brief.durationSeconds = 13
    if (kind === 'overlap') creative.narration[1]!.startSeconds = 6
    if (kind === 'speech') creative.narration[0]!.endSeconds = 1
    if (kind === 'clip-id') creative.clips[1]!.id = creative.clips[0]!.id
    if (kind === 'hook') creative.hook = 'unknown-opening'
    if (kind === 'duplicate-highlight') creative.highlights.push(creative.highlights[0]!)
    if (kind === 'unused-clip') creative.clips.push({ ...creative.clips[0]!, id: 'unused' })
    if (kind === 'numeric-state') creative.clips[0]!.continuityIn = '0'
    expect(() => resolvePlan(briefSchema.parse(brief), limits, 'explicit')).toThrow()
  },
)

it('shows the exact narration, source ranges and unresolved provider settings in the native review', () => {
  const preview = generationPreview(resolvePlan(directedBrief, limits, 'explicit'), {
    executable: 'pavo', cwd: '/workspace', environment: 'testcn', apiUrl: 'https://api.example/api', webUrl: 'https://example.com',
    waitSeconds: 1, timeoutMs: 2000, graceMs: 100, maxOutputBytes: 1024,
  }, true, 'sha256:product')
  expect(renderGenerationReview(preview)).toMatchSnapshot()
})

it('derives an unspecified directed duration from the edits instead of the legacy default', () => {
  const brief = structuredClone(directedBrief)
  delete brief.durationSeconds
  const plan = resolvePlan(brief, limits, 'explicit')
  expect(plan.durationSeconds).toBe(12)
  expect(plan.id).toBe(resolvePlan(directedBrief, limits, 'explicit').id)
  expect(() => resolvePlan({ ...brief, durationSeconds: 30 }, limits, 'explicit')).toThrow('Edited shots total 12s, but durationSeconds is 30s')
})

it('identifies the exact narration segment and allowed character count for repair', () => {
  const brief = structuredClone(directedBrief)
  brief.creative!.narration[0]!.text = '字'.repeat(36)
  expect(() => resolvePlan(brief, limits, 'explicit')).toThrow('Narration segment 1 (0–7s) contains 36 characters; limit 35 including punctuation')
})


it('saves only quality goals for canvas Agent and ignores unused explicit model defaults in plan identity', () => {
  const plan = resolvePlan(directedBrief, limits, 'agent')
  expect(planSchema.parse(plan)).toEqual(plan)
  expect(plan.quality).toEqual({ modelSelection: 'agent', videoResolution: 'fhd', imageResolution: 'hd', exportResolution: 'fhd' })
  const changed = { ...limits, quality: { ...quality, videoModel: 'wan2.7', imageModel: 'other-image' } }
  expect(resolvePlan(directedBrief, changed, 'agent').id).toBe(plan.id)
  expect(renderQuality(plan.quality)).toContain('由 Pavo 画布 Agent 自主选择')
  const override = { videoResolution: 'uhd', imageResolution: 'uhd', exportResolution: 'uhd' }
  const higher = resolvePlan(briefSchema.parse({ ...directedBrief, quality: override }), limits, 'agent')
  expect(higher.id).not.toBe(plan.id)
  expect(renderQuality(higher.quality)).toContain('2160×3840')
})

it('omits historical model bindings from canvas preview and dispatch without rewriting the saved plan', () => {
  const plan = resolvePlan(directedBrief, limits, 'explicit')
  const saved = structuredClone(plan)
  const prompt = renderProductionPrompt(plan, 'agent')
  for (const model of ['seedance-2-0', 'nano2', 'resolution=fhd', '必须使用以上模型']) expect(prompt).not.toContain(model)
  expect(prompt).toContain('1080×1920')
  expect(prompt).toContain('自行查询当前可用能力')
  expect(plan).toEqual(saved)
  expect(renderProductionPrompt(plan, 'explicit')).toContain('seedance-2-0')
  const delegated = resolvePlan(directedBrief, limits, 'agent')
  expect(() => renderProductionPrompt(delegated, 'explicit')).toThrow(/重新保存计划/)
})
