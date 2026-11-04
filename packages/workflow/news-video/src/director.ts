/** Presenter performance and mandatory news-image choreography, resolved before submission. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { NewsVideoBrief, NewsVideoPlan } from './plan.ts'
import { NewsVideoError } from './errors.ts'

const text = z.string().trim().min(1).max(2000)
const ratio = z.number().positive().lt(1)
/** Deployment-owned presenter and choreography; omission retains source-image narration. */
export const directorSettingsSchema = z.object({
  presenterReferenceFile: z.string().min(1).refine(isAbsolute, 'Use an absolute presenter image path'),
  presenterDescription: text,
  posterEnterRatio: ratio, posterFullRatio: ratio, posterReturnRatio: ratio, presenterFullRatio: ratio,
  posterAreaRatio: ratio, endingHoldSeconds: z.number().positive(),
  coverHoldSeconds: z.number().positive(), minImageHoldSeconds: z.number().positive(),
  imagesPerCard: z.number().int().min(1).max(2),
}).strict().refine(v => v.posterEnterRatio < v.posterFullRatio && v.posterFullRatio < v.posterReturnRatio
  && v.posterReturnRatio < v.presenterFullRatio, 'Poster entrance, display and return must be ordered')
/** Model-owned delivery directions; spoken words remain exclusively in segment narration. */
export const performanceSchema = z.object({
  tone: text, endingReaction: text,
}).strict()
/** A concrete local image identity, frozen with the plan and checked before submission. */
export const presenterSchema = z.object({ file: z.string().refine(isAbsolute), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
/** Resolved visual timeline; image indices are one-based within plan.images, excluding the presenter. */
export const directorPlanSchema = z.object({
  template: z.literal('presenter-poster-v1'), presenter: presenterSchema,
  performance: performanceSchema, presenterDescription: text,
  posterEnterSeconds: z.number(), posterFullSeconds: z.number(), posterReturnSeconds: z.number(),
  presenterFullSeconds: z.number(), speechEndSeconds: z.number(), posterAreaRatio: ratio,
  cards: z.array(z.object({ startSeconds: z.number(), endSeconds: z.number(),
    imageIndices: z.array(z.number().int().positive()).min(1).max(2),
    factIndices: z.array(z.number().int().nonnegative()).min(1),
  }).strict()),
}).strict()
/** Validated configurable director recipe. */
export type DirectorSettings = z.infer<typeof directorSettingsSchema>
/** Frozen presenter identity; the image does not define or clone a voice. */
export type PresenterReference = z.infer<typeof presenterSchema>
/** Saved news-image and presenter choreography. */
export type NewsDirection = z.infer<typeof directorPlanSchema>

/** Capture a configured portrait, failing before any provider operation when unreadable.
 * @param file Absolute local reference path owned by the deployment.
 * @returns Image path and content digest for later comparison.
 */
export async function readPresenter(file: string): Promise<PresenterReference> {
  let bytes: Buffer
  try { bytes = await readFile(file) } catch (error) {
    throw new NewsVideoError('PRESENTER_FILE_UNAVAILABLE', '主播参考图不可读取，请检查新闻插件 director.presenterReferenceFile；尚未提交生成。', { cause: error })
  }
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (!jpeg && !png) throw new NewsVideoError('PRESENTER_IMAGE_INVALID', '主播参考图需为 JPEG 或 PNG；尚未提交生成。')
  return { file, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Resolve the approved presenter/poster sequence and allocate every selected report image.
 * @param brief Sourced script with per-line performance and image assignments.
 * @param settings Deployment choreography.
 * @param presenter Actual configured image identity.
 * @param durationSeconds Exact requested duration.
 * @param imageIds Ordered attached news-image identities.
 * @returns Dual timeline including a speech-free ending and all report-image cards.
 */
export function resolveDirection(brief: NewsVideoBrief, settings: DirectorSettings, presenter: PresenterReference,
  durationSeconds: number, imageIds: readonly string[]): NewsDirection {
  if (!brief.cover || !brief.performance) throw new NewsVideoError('DIRECTOR_REQUIRED', '请补充封面与 performance：整体语气、自然收尾反应。')
  if (brief.presentation) throw new NewsVideoError('PRESENTATION_CONFLICT', '导演模板已配置固定主播，不要同时传仅开头出镜的旧 presentation。')
  if (brief.segments[0]?.role !== 'hook' || brief.segments.at(-1)?.role !== 'commentary'
    || brief.segments.some(part => !part.delivery || !part.role)) {
    throw new NewsVideoError('PERFORMANCE_REQUIRED', '每段需有 role 和 delivery；第一段 hook，结尾 commentary。先写完整口语故事，再按表达节奏分段。')
  }
  const at = (value: number) => Math.round(durationSeconds * value * 100) / 100
  const posterFullSeconds = at(settings.posterFullRatio)
  const posterReturnSeconds = at(settings.posterReturnRatio)
  const speechEndSeconds = durationSeconds - settings.endingHoldSeconds
  if (at(settings.presenterFullRatio) >= speechEndSeconds
    || (brief.segments.at(-1)?.durationSeconds ?? 0) <= settings.endingHoldSeconds) {
    throw new NewsVideoError('DIRECTOR_TIMING', '时长无法容纳人物回场、点评和结尾留白，请调整导演配置或片长。')
  }
  const entries = brief.reportImages ?? []
  if (entries.length !== imageIds.length || imageIds.some(id => !entries.some(entry => entry.imageId === id))) {
    throw new NewsVideoError('REPORT_IMAGES_REQUIRED', '请在 reportImages 中逐一编排全部选用的新闻图，写明用途和 factIndices；不要只选两个示意图。')
  }
  const groups = []
  for (let i = 0; i < entries.length; i += settings.imagesPerCard) groups.push(entries.slice(i, i + settings.imagesPerCard))
  const available = posterReturnSeconds - posterFullSeconds - settings.coverHoldSeconds
  const hold = available / groups.length
  if (hold < settings.minImageHoldSeconds) {
    throw new NewsVideoError('IMAGE_TIMELINE_TOO_SHORT', `共有 ${entries.length} 张新闻图，当前片长无法逐组清楚展示。请保留素材，调整片长或 imagesPerCard；不要静默漏图或快速闪图。`)
  }
  const cards = groups.map((group, i) => ({
    startSeconds: Math.round((posterFullSeconds + settings.coverHoldSeconds + i * hold) * 100) / 100,
    endSeconds: i === groups.length - 1 ? posterReturnSeconds
      : Math.round((posterFullSeconds + settings.coverHoldSeconds + (i + 1) * hold) * 100) / 100,
    imageIndices: group.map(entry => imageIds.indexOf(entry.imageId) + 1),
    factIndices: [...new Set(group.flatMap(entry => entry.factIndices))],
  }))
  for (const [i, card] of cards.entries()) {
    let cursor = 0
    const spokenFacts = brief.segments.flatMap((segment) => {
      const start = cursor
      cursor += segment.durationSeconds
      return start < card.endSeconds && cursor > card.startSeconds ? segment.factIndices : []
    })
    if (groups[i]?.some(entry => !entry.factIndices.some(fact => spokenFacts.includes(fact)))) {
      throw new NewsVideoError('IMAGE_SPEECH_MISMATCH', `第 ${i + 1} 组新闻图与 ${card.startSeconds}–${card.endSeconds} 秒的口播事实不对应，请调整 reportImages 顺序或事实叙述顺序。`)
    }
  }
  return {
    template: 'presenter-poster-v1', presenter, performance: brief.performance,
    presenterDescription: settings.presenterDescription, posterEnterSeconds: at(settings.posterEnterRatio),
    posterFullSeconds, posterReturnSeconds, presenterFullSeconds: at(settings.presenterFullRatio),
    speechEndSeconds, posterAreaRatio: settings.posterAreaRatio,
    cards,
  }
}

/** Compile the resolved performance and visual timelines without reassigning dialogue at cuts.
 * @param plan Saved source plan.
 * @param direction Captured director recipe and portrait.
 * @returns Natural-language instructions for one native-audio video with full-reference inputs.
 */
export function directorPrompt(plan: NewsVideoPlan, direction: NewsDirection): string {
  let start = 0
  const lines = plan.segments.map((part, index) => {
    const begin = start
    start += part.durationSeconds
    const end = index === plan.segments.length - 1 ? direction.speechEndSeconds : start
    return `${begin}–${end} 秒：“${part.narration}”\n表演：${'delivery' in part ? part.delivery : ''}；${'role' in part && part.role === 'commentary' ? '这是主播基于报道的个人点评，不是新增新闻事实。' : '以已核对的报道事实为依据。'}`
  })
  return [
    '【全能参考与素材绑定】\n使用全能参考：输入图片 1 是固定成年主播照片，其余输入依次为下方列出的新闻资料图。每张资料图都要真实进入画面，不得只提取颜色或用文字贴纸代替。主播照片只固定外观，不是声线克隆素材。',
    `先根据新闻原图制作一张精美竖版封面，标题“${plan.cover?.headline}”，构图：${plan.cover?.visual}。封面只生成一份、同时单独交付；必须把完成的封面节点、主播照片和全部新闻资料图显式连接为本次视频的全能参考输入。封面未完成或模型不支持全部参考图时停止并说明，不要漏图或直接生成视频。`,
    `【人物与声音表演】\n保持照片中的同一个成年女生：${direction.presenterDescription}。近距离稳定自拍视角，嘴边无笔或遮挡物，设备在画外。${direction.performance.tone}。根据新闻语境递进表达，有承接、重音、自然呼吸和反应；严肃事件保持克制，不强行笑。不要正式播音腔或逐条读摘要。画面、口型、表情和声音在一次视频生成中完成。`,
    `【完整台词与表演时间轴】\n只读引号里的台词，不读表演要求；同一个人连续讲同一件事情，不逐镜重新起腔。\n${lines.join('\n\n')}\n${direction.speechEndSeconds}–${plan.durationSeconds} 秒：台词说完后，${direction.performance.endingReaction}。不再补话，保留尾音和自然反应。`,
    `【强制画面编排；不改变口播时间】\n0–${direction.posterEnterSeconds} 秒：主播近景直接开讲。\n${direction.posterEnterSeconds}–${direction.posterFullSeconds} 秒：完整新闻封面从右侧平滑飞入，轻微阴影、描边，柔和减速停稳。\n${direction.posterFullSeconds}–${direction.cards[0]?.startSeconds ?? direction.posterReturnSeconds} 秒：完整封面占主画面约 ${Math.round(direction.posterAreaRatio * 100)}%，主播缩至角落小窗，不能遮挡标题与资料。\n${direction.cards.map(card => `${card.startSeconds}–${card.endSeconds} 秒：展示新闻资料图 ${card.imageIndices.join('、')}（实际输入图片 ${card.imageIndices.map(i => i + 1).join('、')}）${card.imageIndices.length > 1 ? '，双图卡并列' : '，完整图片卡片'}；这些图用于事实 ${card.factIndices.map(i => i + 1).join('、')}。由前一张卡片平滑推入/交叠转场，保持原图主体可辨认；轻缓推进，并用描边强调当前解说对应的细节。主播保留角落小窗，同一声音不停顿。`).join('\n')}\n${direction.posterReturnSeconds}–${direction.presenterFullSeconds} 秒：资料卡平滑缩至侧上方，主播恢复主画面，承接正在说的点评，不突然硬切。\n${direction.presenterFullSeconds}–${direction.speechEndSeconds} 秒：主播完成点评，资料卡保持可见。\n${direction.speechEndSeconds}–${plan.durationSeconds} 秒：稳定收尾，不切镜、不加新字或新特效、不突然黑屏。`,
    '【效果与检查】\n必需：封面飞入、资料图卡片转场、事实细节描边/局部强调、卡片缩小返回人物。一次只保留一种主要运动，不闪白、不旋转翻滚，不新增配音或罐头笑声。资料展示顺序要跟随相应口播事实；以这份双时间轴为准，不把每段独立生成。回传每张图的使用情况和实际特效；未实现时列明缺项，不宣称全部达成。',
  ].join('\n\n')
}
