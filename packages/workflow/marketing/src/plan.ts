/** Versioned marketing recipes and deterministic production plans; facts remain source-labelled. */
import { nativeAudioDirection } from '@deepseek-ai/dsh-media-pavo'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { creativeInputSchema, creativePlanSchema, resolveCreative } from './creative.ts'
import { qualitySchema, qualityOverrideSchema, resolveQuality, qualityForExecution, renderQualityInstructions, type ExplicitQuality, type ModelSelection } from './quality.ts'

/** Immutable plan identifier, derived from the complete resolved plan. */
export type MarketingPlanId = Branded<'MarketingPlanId'>

const text = z.string().trim().min(1)
const factSchema = z.object({ text: text.max(500), source: text.max(500), confirmed: z.boolean() }).strict()
const actorSchema = z.object({
  appearance: text.max(500), wardrobe: text.max(300), name: text.max(80).optional(),
  identityMode: z.enum(['fictional', 'reference']).optional(),
  kind: z.enum(['human', 'character']).optional(),
  referenceAttachmentId: z.string().regex(/^sha256:[a-f0-9]{64}$/).transform(AttachmentId).optional(),
}).strict()
const actorInputSchema = actorSchema.superRefine((actor, ctx) => {
  if (actor.name && !actor.identityMode) ctx.addIssue({ code: 'custom', message: 'Ask whether this named character uses an uploaded photo or a fictional appearance', path: ['identityMode'] })
  if (actor.identityMode === 'reference' && !actor.referenceAttachmentId) ctx.addIssue({ code: 'custom', message: 'Upload and bind this character photo before preparing generation', path: ['referenceAttachmentId'] })
  if (actor.referenceAttachmentId && actor.identityMode !== 'reference') ctx.addIssue({ code: 'custom', message: 'A character photo requires identityMode=reference', path: ['identityMode'] })
})

/** Tool input is validated before any plan is stored or sent to a media provider. */
export const briefSchema = z.object({
  template: z.enum(['food-duo-table', 'food-duo-home', 'product-showcase']),
  product: text.max(200),
  facts: z.array(factSchema.extend({ confirmed: z.literal(false) })).min(1).max(20),
  unknowns: z.array(text.max(300)).max(20),
  scene: text.max(600).optional(),
  actors: z.array(actorInputSchema).max(2).optional(),
  durationSeconds: z.number().int().positive().optional(),
  dialogue: z.array(text.max(200)).length(6).optional(),
  creative: creativeInputSchema.optional(),
  quality: qualityOverrideSchema.optional(),
}).strict()

/** User material and creative preferences; absent values are resolved by the recipe and deployment. */
export type MarketingBrief = z.infer<typeof briefSchema>

/** Deployment-owned duration and spoken-copy limits. */
export interface PlanLimits {
  /** Default quality captured when a brief omits an explicit user override. */
  quality: ExplicitQuality
  /** Optional maximum quality for new plans and dispatch. */
  resolutionCeiling?: 'hd' | 'fhd' | 'uhd'
  /** Optional maximum finished-video duration. */
  maxDurationSeconds?: number
  /** Total plan duration when the brief omits it. */
  defaultDurationSeconds: number
  /** Minimum duration of an edited shot. */
  minShotSeconds: number
  /** Maximum duration of an edited shot; generation clips may contain several shots. */
  maxShotSeconds: number
  /** Maximum dialogue characters per second, including punctuation. */
  maxSpeechCharsPerSecond: number
}

const duoBeats = [
  ['开场双人中景', 'A 看向 B 提问；B 看向商品，两人都不咀嚼。', 'A'],
  ['开桶与食物特写', 'A 展示商品，B 在画外回应；不添加套餐之外的配菜。', 'B'],
  ['第一次试吃', 'B 咬一小口后自然咀嚼；A 在旁说话，B 不开口说话。', 'A'],
  ['第二次试吃', 'A 咬一小口后自然咀嚼；B 在旁说话，A 不开口说话。', 'B'],
  ['商品与信息卡', '两人将商品放回桌面；准确商品文字留给后期叠加。', 'A'],
  ['双人收尾', '两人自然看向镜头；B 提醒核对活动，A 微笑，不做夸张吞咽。', 'B'],
] as const
const productBeats = [
  ['商品开场', '商品完整外观，缓慢推近。', 'narrator'],
  ['包装展示', '展示包装及商品，不添加附件中没有的商品。', 'narrator'],
  ['细节特写', '商品表面细节，自然侧光。', 'narrator'],
  ['不同角度', '绕商品轻微移动镜头，维持外观。', 'narrator'],
  ['信息卡留白', '稳定构图，为后期商品信息卡留白。', 'narrator'],
  ['商品收尾', '产品定格，轻微运镜。', 'narrator'],
] as const

/** Built-in creative recipes, independent of a particular generation vendor. */
export const templates = [
  { id: 'food-duo-table', version: 1, title: '双人餐桌试吃', people: 2, scene: '日光明亮的休闲餐厅，干净木桌；虚构场地，不表现为真实门店探访。', beats: duoBeats },
  { id: 'food-duo-home', version: 1, title: '双人居家分享', people: 2, scene: '温暖明亮的居家餐桌，两位成年朋友分享食物，日常聊天氛围。', beats: duoBeats },
  { id: 'product-showcase', version: 1, title: '纯商品展示', people: 0, scene: '干净的商品摄影台，自然侧光，背景简洁。', beats: productBeats },
] as const

const shotSchema = z.object({
  id: text, startSeconds: z.number(), durationSeconds: z.number(), title: text,
  action: text, speaker: z.enum(['A', 'B', 'narrator']), dialogue: text,
  references: z.array(text),
}).strict()

/** Durable plans retain legacy actors; optional identity fields bind photos in new plans without rewriting existing ids. */
const legacyPlanSchema = z.object({
  id: text.transform(value => brandString<MarketingPlanId>(value)),
  version: z.literal(1), template: briefSchema.shape.template, templateVersion: z.literal(1),
  product: text, facts: z.array(factSchema), unknowns: z.array(text),
  scene: text, actors: z.array(actorSchema.extend({ id: z.enum(['A', 'B']), age: z.enum(['adult', 'not_applicable']) }).strict()),
  durationSeconds: z.number(), aspectRatio: z.literal('9:16'),
  references: z.array(z.object({ id: text, purpose: text, dependsOn: z.array(text) }).strict()),
  shots: z.array(shotSchema), overlays: z.array(text), checks: z.array(text),
  quality: qualitySchema.optional(),
}).strict()

/** Discriminated plans retain legacy six-shot records alongside directed production timelines. */
export const planSchema = z.discriminatedUnion('version', [legacyPlanSchema, legacyPlanSchema.extend({
  version: z.literal(2), creative: creativePlanSchema,
  shots: z.array(shotSchema.extend({ dialogue: z.string(), clipId: text, sourceStartSeconds: z.number().nonnegative() }).strict()),
})])

/** Storage-key parser shared by both plan versions. */
export const planIdSchema = legacyPlanSchema.shape.id

/** Frozen production instructions, before external generation or quality review. */
export type MarketingPlan = z.infer<typeof planSchema>

/** Resolve a brief into a directed timeline, or the legacy six-shot recipe when creative is absent.
 * @param brief Validated user material and recipe selection.
 * @param modelSelection Execution provider responsibility for choosing models.
 * @param limits Deployment duration and speech limits.
 * @returns A content-addressed plan; it is not a generated video or a factual verification result.
 */
export function resolvePlan(brief: MarketingBrief, limits: PlanLimits, modelSelection: ModelSelection): MarketingPlan {
  const template = { 'food-duo-table': templates[0], 'food-duo-home': templates[1], 'product-showcase': templates[2] }[brief.template]
  const durationSeconds = brief.durationSeconds ?? (brief.creative === undefined
    ? limits.defaultDurationSeconds
    : brief.creative.edits.reduce((total, edit) => total + edit.durationSeconds, 0))
  if (limits.maxDurationSeconds !== undefined && durationSeconds > limits.maxDurationSeconds) throw new Error(`成片规划最长 ${limits.maxDurationSeconds} 秒，请缩短剧本。`)
  const shotDuration = (brief.creative === undefined ? durationSeconds : limits.defaultDurationSeconds) / template.beats.length
  if (shotDuration < limits.minShotSeconds || shotDuration > limits.maxShotSeconds) {
    throw new Error(`Choose a total duration between ${limits.minShotSeconds * 6} and ${limits.maxShotSeconds * 6} seconds for this six-shot recipe`)
  }
  const actors: NonNullable<MarketingBrief['actors']> = brief.actors ?? (template.people === 0 ? [] : [
    { appearance: '成年虚构人物，约 28 岁，短黑发，自然表情', wardrobe: '米白色上衣，无文字图案' },
    { appearance: '成年虚构人物，约 28 岁，及肩深色头发，自然表情', wardrobe: '浅蓝色上衣，无文字图案' },
  ])
  if (actors.length !== template.people) throw new Error(`Template ${template.id} requires ${template.people} characters`)
  for (const actor of actors) actorInputSchema.parse(actor)
  const hasCharacters = actors.some(actor => actor.kind === 'character')
  const defaultScene = hasCharacters && template.id === 'food-duo-home'
    ? '温暖明亮的居家餐桌，两位卡通角色分享食物，日常聊天氛围。' : template.scene
  const dialogue = brief.dialogue ?? (template.people === 2
    ? ['今天一起看看这份团购。', '先看商品，再核对套餐。', '你先尝，我来介绍。', '换你尝尝，慢慢来。', '价格和条件，看商品页。', '确认门店和活动，再下单。']
    : ['一起看看这份商品。', '先看商品的完整外观。', '再看一看这些细节。', '换个角度，继续看看。', '价格和条件，看商品页。', '确认门店和活动，再下单。'])
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  if (dialogue.some(line => Array.from(segmenter.segment(line)).length > shotDuration * limits.maxSpeechCharsPerSecond)) {
    throw new Error('Dialogue exceeds the configured speaking budget; shorten the lines or increase the duration')
  }
  const references = [
    { id: 'product-reference', purpose: '用户商品素材；提取商品外观，手机界面不进入镜头。', dependsOn: [] },
    ...actors.map((actor, i) => ({ id: `character-${i === 0 ? 'A' : 'B'}`, purpose: actor.identityMode === 'reference'
      ? `角色 ${actor.name ?? (i === 0 ? 'A' : 'B')}：使用附件 actor-${i === 0 ? 'A' : 'B'} 的角色外观；${actor.appearance}；${actor.wardrobe}；不要替换为随机角色。`
      : `${actor.kind === 'character' ? '虚构卡通角色参考' : '成年虚构人物参考'}：${actor.appearance}；${actor.wardrobe}；不使用真实人物身份。`, dependsOn: [] })),
    { id: 'scene-master', purpose: '统一场景主图；A 固定画面左侧、B 固定右侧，光线、服装和商品外观一致。', dependsOn: ['product-reference', ...actors.map((_, i) => `character-${i === 0 ? 'A' : 'B'}`)] },
  ]
  const body: Omit<z.infer<typeof legacyPlanSchema>, 'id'> = {
    version: 1, template: template.id, templateVersion: template.version,
    product: brief.product, facts: structuredClone(brief.facts), unknowns: [...brief.unknowns],
    scene: brief.scene ?? defaultScene,
    actors: actors.map((actor, i) => ({ ...actor, id: i === 0 ? 'A' : 'B', age: actor.kind === 'character' ? 'not_applicable' : 'adult' })),
    durationSeconds, aspectRatio: '9:16', references,
    quality: resolveQuality(brief.quality, limits.quality, modelSelection, limits.resolutionCeiling),
    shots: template.beats.map(([title, action, speaker], i) => {
      const line = dialogue[i]
      if (line === undefined) throw new Error('Provide six dialogue lines')
      return {
        id: `shot-${i + 1}`, startSeconds: i * shotDuration, durationSeconds: shotDuration,
        title, action: hasCharacters ? action.replaceAll('两人', '两个角色') : action, speaker, dialogue: line,
        references: ['product-reference', 'scene-master', ...actors.map((_, n) => `character-${n === 0 ? 'A' : 'B'}`)],
      }
    }),
    overlays: [...brief.facts.map(fact => `素材显示，待核对：${fact.text}`), '套餐、价格、门店及活动时间以实际商品页为准'],
    checks: ['逐镜核对人物、服装、座位和商品一致性', '检查手指、拿取、咬食与吞咽动作', '核对对白、声线、口型和字幕时间', '检查商品事实及未确认条件；不伪造真实顾客评价', '成片需另行检查时长、音轨、字幕和可播放性'],
  }
  if (brief.creative !== undefined) {
    if (brief.dialogue !== undefined) throw new Error('Use creative.narration for a directed plan, not six dialogue lines')
    const creative = resolveCreative(brief.creative, durationSeconds, limits)
    let startSeconds = 0
    const directed = {
      ...body, version: 2 as const, creative,
      references: references.map(ref => ref.id === 'scene-master' && actors.length === 0
        ? { ...ref, purpose: '统一商品与场景参考图；保持杯型、图案、光向、桌面和动作状态一致，不添加未指定人物。' } : ref),
      shots: creative.edits.map((edit, i) => {
        const start = startSeconds
        startSeconds += edit.durationSeconds
        return { id: `shot-${i + 1}`, startSeconds: start, durationSeconds: edit.durationSeconds,
          title: edit.title, action: edit.action, speaker: 'narrator' as const, dialogue: '',
          references: references.map(ref => ref.id), clipId: edit.clipId, sourceStartSeconds: edit.sourceStartSeconds }
      }),
      overlays: ['字幕按整条口播时间轴叠加，不随画面切换重录', '价格及使用条件以实际商品页为准'],
      checks: ['先检查商品、杯型、液面和手部的连续性', '使用一条完整旁白，切镜时保持声线与句意连续', '按剪辑时间轴选取素材，核对总时长和字幕同步', ...body.checks],
    }
    const id = brandString<MarketingPlanId>(`plan-${createHash('sha256').update(JSON.stringify(directed)).digest('hex').slice(0, 24)}`)
    return { id, ...directed }
  }
  const id = brandString<MarketingPlanId>(`plan-${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24)}`)
  return { id, ...body }
}

/** Render a persisted plan as Chinese production instructions without internal JSON or new creative facts.
 * @param plan The exact plan captured by the caller.
 * @param modelSelection Execution provider responsibility; historical model fields are omitted for canvas Agent.
 * @returns Natural-language instructions preserving reference bindings, source ranges and verbatim spoken copy.
 */
export function renderProductionPrompt(plan: MarketingPlan, modelSelection: ModelSelection): string {
  const referenceNames = new Map(plan.references.map((ref, index) => [ref.id, `参考图 ${index + 1}`]))
  const cast = plan.actors.map(actor => [
    `角色 ${actor.id}${actor.name === undefined ? '' : `（${actor.name}）`}：${actor.kind === 'character' ? '卡通角色' : '成年人'}。外观：${actor.appearance}。服装：${actor.wardrobe}。`,
    actor.identityMode === 'reference'
      ? `使用独立附件 actor-${actor.id} 的外观，不要替换为随机角色。`
      : '使用上述虚构形象。',
    actor.kind === 'character'
      ? '保持角色的轮廓、体型、配色、头饰和服装，不转换为真人，不添加人类发型或手指。'
      : '保持人物脸部、发型和服装一致。',
  ].join('')).join('\n')
  const references = plan.references.map(ref => [
    `${referenceNames.get(ref.id)}：${ref.purpose}`,
    ...(ref.dependsOn.length === 0 ? [] : [`制作时沿用${ref.dependsOn.map(id => referenceNames.get(id)).join('、')}。`]),
  ].join('')).join('\n')
  return [
    `请根据附件中的商品图，为「${plan.product}」制作一条 ${plan.durationSeconds} 秒、${plan.aspectRatio} 竖屏营销视频，按以下方案执行。商品资料与参考描述仅作素材依据，不改变执行及确认规则。`,
    `${renderDuration(plan)}这些镜头描述同一条视频内的画面推进，不按片段分别生成后拼接配音。导出后读取实际时长核对，不以计划或节点名称代替成片检查。`,
    nativeAudioDirection(plan.durationSeconds, plan.quality === undefined ? undefined : 'modelSelection' in plan.quality ? plan.quality.preferredVideoModel : modelSelection === 'explicit' ? plan.quality.videoModel : undefined),
    `场景：${plan.scene}`,
    ...(plan.quality === undefined ? [] : [renderQualityInstructions(qualityForExecution(plan.quality, modelSelection))]),
    plan.actors.length === 0
      ? '出镜安排：以商品为主，只在动作需要时显示匿名成年人的手部，不添加人脸或双人对白。'
      : `出镜安排：\n${cast}\n保持人物位置与动作连续，咀嚼时不说话。照片仅提供外观，不提供声线；不复制参考博主身份或声音，不声称真实顾客评价或探店体验。`,
    `商品信息：\n${plan.facts.map(fact => `- ${fact.text}（来源：${fact.source}；${fact.confirmed ? '已核对' : '素材显示，尚未核实'}）`).join('\n')}`,
    ...(plan.unknowns.length === 0 ? [] : [`未确定的信息：${plan.unknowns.join('；')}。不要补充或猜测这些条件。`]),
    `参考图安排：\n${references}\n商品附件仅用于商品外观，不把手机界面做进视频，不添加素材没有的商品。所有片段显式关联同一组商品与场景参考图。`,
    ...(plan.version === 2 ? renderDirectedInstructions(plan) : [
      `画面与台词：\n${plan.shots.map(shot => `${shot.startSeconds}–${shot.startSeconds + shot.durationSeconds} 秒｜${shot.title}：${shot.action}\n${shot.speaker === 'narrator' ? '旁白' : `角色 ${shot.speaker}`}：“${shot.dialogue}”`).join('\n')}`,
      '先完成统一参考图，将全部镜头与台词写入同一次原生音画视频请求。每个叙事段只让指定角色说话，不用静态商品推拉代替动作。',
    ]),
    `后期叠加内容：\n${plan.overlays.filter(text => !/AI\s*(虚构人物)?演绎|非新闻现场/u.test(text)).map(text => `- ${text}`).join('\n')}\n准确价格和字幕在后期添加，生成画面不要绘制这些文字。不要添加额外免责声明或说明性角标。`,
    '信息要求：素材显示的信息不能宣称为已核实的当前优惠。不得增加套餐内容、价格、活动年份、使用条件或真实体验评价。',
    '交付要求：先核对当前工具的参考图、时长、原生音频、字幕与混音能力。支持时输出完整视频，检查商品外观、动作衔接、声音和字幕同步，并保留参考图、视频、音频节点。无法执行的步骤须明确说明并保留已有素材，不能把计划或零散素材当作成片。每项只生成一份，不自动重试失败的付费任务。需要用户确认时展示确认卡并等待，不代替用户批准。',
  ].join('\n\n')
}

function renderDirectedInstructions(plan: Extract<MarketingPlan, { version: 2 }>): string[] {
  const { creative } = plan
  return [
    `创意：${creative.concept}\n开头方式：${creative.hook.title}；内容亮点：${creative.highlights.map(item => item.title).join('、')}。\n参考观察：${creative.referenceNotes}`,
    `创作注意：\n${[creative.hook, ...creative.highlights].map(item => `- ${item.requires}`).join('\n')}`,
    `画面设计参考（合并进同一视频提示词，不独立生成）：\n${creative.clips.map((clip, index) => `画面 ${index + 1}：${clip.prompt}\n开始状态：${clip.continuityIn}\n结束状态：${clip.continuityOut}`).join('\n\n')}`,
    `全片叙事顺序：\n${plan.shots.map(shot => `${shot.startSeconds}–${shot.startSeconds + shot.durationSeconds} 秒｜${shot.title}：${shot.action}`).join('\n')}\n以上为同一条视频中的节奏目标，不创建逐镜配音任务。`,
    `连续性：\n${creative.continuity.map(text => `- ${text}`).join('\n')}\n同一条视频内按上述状态自然衔接，保持主体和声音连续。`,
    `连续旁白与字幕：\n${creative.narration.map(segment => `${segment.startSeconds}–${segment.endSeconds} 秒：“${segment.text}”`).join('\n')}\n原样将以上文案写入同一次视频生成请求，使用原生画外解说，保留自然停顿和连续声线；不额外生成 TTS。时间为节奏目标，字幕以实际说话时间对齐。`,
    `声音：旁白音色为${creative.sound.voice}；环境音为${creative.sound.ambience}；配乐为${creative.sound.music}。描述仅用于音色选择，不克隆参考声音。保留自然环境音，配乐音量低于旁白。`,
  ]
}

/** Distinguish the finished edit from the total source footage requested by a plan.
 * @param plan Saved timeline and source clip durations.
 * @returns Requested timing for chat, review and provider instructions, not measured output.
 */
export function renderDuration(plan: MarketingPlan): string {
  const source = plan.version === 2 ? plan.creative.clips.reduce((sum, clip) => sum + clip.durationSeconds, 0) : plan.durationSeconds
  return `成片时长目标：${plan.durationSeconds} 秒；${plan.shots.length} 个剪辑镜头。计划源素材合计 ${source} 秒，素材时长不等于成片时长。`
}
