/** Creative choices and continuous-audio timelines, independent of a media vendor. */
import { z } from 'zod'

const text = z.string().trim().min(1)
const entrySchema = z.object({ id: text, version: z.number().int().positive(), title: text, technique: text, requires: text }).strict()

/** Built-in hooks and highlights; plans retain the selected entries rather than a live catalog reference. */
export const creativeCatalog = {
  hooks: [
    { id: 'process-reveal', version: 1, title: '制作过程开场', technique: '第一帧直接展示加料、掰开或倒入动作，逐步揭晓成品。', requires: '有可辨认的商品与制作参考；未知配方只做成品展示，不编造制作工艺。' },
    { id: 'natural-question', version: 1, title: '生活化问答', technique: '从眼前商品引出一句具体问题，另一人自然回答，画外对话贯穿特写。', requires: '明确人物关系与场景；不编造真实顾客体验。' },
    { id: 'price-contrast', version: 1, title: '价格反差', technique: '让可见分量与素材标价形成对照，避免先铺陈品牌。', requires: '商品规格和价格都有来源；划线价不能直接宣称原价，截图不能证明现价。' },
    { id: 'visual-curiosity', version: 1, title: '视觉悬念', technique: '先给一个诱人的局部或动作，再展示完整商品。', requires: '特写和成品必须是同一商品，不用额外配料制造卖点。' },
    { id: 'timely-reason', version: 1, title: '当下理由', technique: '从天气、节气或有来源的活动引出商品使用场景。', requires: '活动时间、上新和限量需有依据；不照搬参考视频的紧迫性。' },
  ],
  highlights: [
    { id: 'ingredient-detail', version: 1, title: '加料细节', technique: '同一杯中呈现有依据的配料层次，夹起、舀起或倒入后及时承接成品。', requires: '配料名称与用量分开核对，未知数量不宣称。' },
    { id: 'appetite-closeup', version: 1, title: '食欲特写', technique: '用食物质感、液体流动和自然反光表现商品。', requires: '保持真实比例；不添加商品没有的拉丝、爆浆或配料。' },
    { id: 'portion', version: 1, title: '分量展示', technique: '用包装、手持或同场景参照物表现实际分量。', requires: '不夸大杯型、份数或套餐内容。' },
    { id: 'packaging', version: 1, title: '包装美感', technique: '统一杯型、图案、配色与构图，收尾回到完整商品。', requires: '以商品素材为外观依据，品牌文字需要核验。' },
    { id: 'daily-interaction', version: 1, title: '日常互动', technique: '端杯、分享和试吃穿插在同一场景，动作自然且有前后状态。', requires: '使用选择的人物；咀嚼时不说台词，不虚构真实评价。' },
  ],
} satisfies { hooks: z.infer<typeof entrySchema>[]; highlights: z.infer<typeof entrySchema>[] }

const narrationSchema = z.object({
  startSeconds: z.number().nonnegative(), endSeconds: z.number().positive(), text: text.max(500),
}).strict()
const clipSchema = z.object({
  id: text.max(80), durationSeconds: z.number().positive(), prompt: text.max(1500),
  continuityIn: text.max(500), continuityOut: text.max(500),
}).strict()
const editSchema = z.object({
  title: text.max(100), durationSeconds: z.number().positive(), action: text.max(500),
  clipId: text.max(80), sourceStartSeconds: z.number().nonnegative(),
}).strict()

/** Model JSON for a chosen concept; narration and edited shots have separate timing. */
const creativeFields = z.object({
  hook: text.max(80), highlights: z.array(text.max(80)).min(1).max(3),
  concept: text.max(600), referenceNotes: text.max(1200),
  narration: z.array(narrationSchema).min(1).max(30),
  clips: z.array(clipSchema).min(1).max(12), edits: z.array(editSchema).min(1).max(30),
  continuity: z.array(text.max(500)).min(1).max(10),
  sound: z.object({ voice: text.max(300), ambience: text.max(300), music: text.max(300) }).strict(),
}).strict()

/** New inputs describe visual continuity states; numeric timestamps alone are insufficient. */
export const creativeInputSchema = creativeFields.superRefine((input, ctx) => {
  for (const [index, clip] of input.clips.entries()) {
    for (const field of ['continuityIn', 'continuityOut'] as const) {
      if (/^[\d.\s:-]+$/.test(clip[field])) ctx.addIssue({ code: 'custom', path: ['clips', index, field],
        message: 'Describe the product, hand and scene state, not a timestamp' })
    }
  }
})

/** Durable creative instructions snapshot the selected catalog entries and the entire production timeline. */
export const creativePlanSchema = creativeFields.omit({ hook: true, highlights: true }).extend({
  hook: entrySchema, highlights: z.array(entrySchema), audioMode: z.literal('continuous-voiceover'),
}).strict()

/** Validate edit coverage, source ranges and continuous speech before a plan can be saved.
 * @param input Parsed concept and production timelines.
 * @param durationSeconds Intended finished duration.
 * @param limits Deployment limits for edited shots and spoken text.
 * @returns An immutable catalog snapshot and validated timeline.
 */
export function resolveCreative(input: z.infer<typeof creativeInputSchema>, durationSeconds: number,
  limits: { minShotSeconds: number; maxShotSeconds: number; maxSpeechCharsPerSecond: number }): z.infer<typeof creativePlanSchema> {
  const hook = creativeCatalog.hooks.find(entry => entry.id === input.hook)
  if (!hook) throw new Error(`Unknown opening ${input.hook}; choose an id from marketing_catalog`)
  const highlights = input.highlights.map((id) => {
    const entry = creativeCatalog.highlights.find(item => item.id === id)
    if (!entry) throw new Error(`Unknown highlight ${id}; choose an id from marketing_catalog`)
    return entry
  })
  if (new Set(input.highlights).size !== highlights.length) throw new Error('Choose each highlight once')
  const clips = new Map(input.clips.map(clip => [clip.id, clip]))
  if (clips.size !== input.clips.length) throw new Error('Generation clip ids must be unique')
  let duration = 0
  for (const edit of input.edits) {
    if (edit.durationSeconds < limits.minShotSeconds || edit.durationSeconds > limits.maxShotSeconds) throw new Error('Edited shot duration is outside the configured limits')
    const clip = clips.get(edit.clipId)
    if (!clip || edit.sourceStartSeconds + edit.durationSeconds > clip.durationSeconds + 0.001) throw new Error(`Shot ${edit.title} exceeds source clip ${edit.clipId}`)
    duration += edit.durationSeconds
  }
  if (Math.abs(duration - durationSeconds) > 0.001) {
    throw new Error(`Edited shots total ${duration}s, but durationSeconds is ${durationSeconds}s. Change edit durations to match the requested total, or omit durationSeconds to derive it from the edits. Changing narration does not change edit duration.`)
  }
  if (input.clips.some(clip => !input.edits.some(edit => edit.clipId === clip.id))) throw new Error('Remove unused generation clips')
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  let previousEnd = 0
  for (const [index, segment] of input.narration.entries()) {
    if (segment.startSeconds < previousEnd || segment.endSeconds <= segment.startSeconds || segment.endSeconds > durationSeconds) throw new Error('Narration must be ordered, non-overlapping and inside the finished video')
    const characters = Array.from(segmenter.segment(segment.text)).length
    const budget = Math.floor((segment.endSeconds - segment.startSeconds) * limits.maxSpeechCharsPerSecond)
    if (characters > budget) throw new Error(`Narration segment ${index + 1} (${segment.startSeconds}–${segment.endSeconds}s) contains ${characters} characters; limit ${budget} including punctuation. Shorten this segment to ${budget} characters or fewer, or extend its time without overlapping other segments or the finished duration.`)
    previousEnd = segment.endSeconds
  }
  return creativePlanSchema.parse({ ...input, hook, highlights, audioMode: 'continuous-voiceover' })
}
