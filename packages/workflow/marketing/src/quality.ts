/** Generation targets with model selection owned by the active execution provider. */
import { z } from 'zod'
import { MarketingError } from './media.ts'

/** Whether the external Agent or the caller chooses concrete generation models. */
export type ModelSelection = 'agent' | 'explicit'

const targets = {
  videoResolution: z.enum(['hd', 'fhd', 'uhd']),
  imageResolution: z.enum(['hd', 'uhd']),
  exportResolution: z.enum(['hd', 'fhd', 'uhd']),
}
const modelCode = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/).max(100).refine(value => value !== 'auto')
const videoSizes = {
  hd: { width: 720, height: 1280, label: '720p' },
  fhd: { width: 1080, height: 1920, label: '1080p' },
  uhd: { width: 2160, height: 3840, label: '4K' },
} as const
const exportCheck = (value: { videoResolution: keyof typeof videoSizes; exportResolution: keyof typeof videoSizes }) =>
  videoSizes[value.exportResolution].width >= videoSizes[value.videoResolution].width
const exportError = { message: 'Export resolution must not be lower than video generation resolution', path: ['exportResolution'] }

/** Video preference and direct-generation model defaults; historical records use these same fields. */
export const explicitQualitySchema = z.object({ ...targets, videoModel: modelCode, imageModel: modelCode }).strict()
  .refine(exportCheck, exportError)
const agentQualitySchema = z.object({ modelSelection: z.literal('agent'), preferredVideoModel: modelCode.optional(), ...targets }).strict().refine(exportCheck, exportError)

/** Persisted quality retains old explicit selections and new Agent-owned selections. */
export const qualitySchema = z.union([explicitQualitySchema, agentQualitySchema])
/** Optional request overrides; canvas Agent planning discards concrete model fields even for direct tool callers. */
export const qualityOverrideSchema = z.object({ ...targets, videoModel: modelCode.optional(), imageModel: modelCode.optional() }).strict()
  .refine(exportCheck, exportError)
/** Saved quality targets, not evidence of actual media dimensions. */
export type ProductionQuality = z.infer<typeof qualitySchema>
/** Deployment defaults, including the video preference forwarded to canvas Agent. */
export type ExplicitQuality = z.infer<typeof explicitQualitySchema>

/** Remove model bindings for Agent execution, including from unsubmitted historical plans.
 * @param quality Saved targets.
 * @param selection The executing provider's model-selection responsibility.
 * @returns Effective targets without mutating the saved record.
 */
export function qualityForExecution(quality: ProductionQuality, selection: ModelSelection): ProductionQuality {
  if (selection === 'agent') return { modelSelection: 'agent', videoResolution: quality.videoResolution,
    imageResolution: quality.imageResolution, exportResolution: quality.exportResolution,
    ...'modelSelection' in quality && quality.preferredVideoModel ? { preferredVideoModel: quality.preferredVideoModel } : {} }
  if ('modelSelection' in quality) throw new MarketingError('PLAN_MODEL_MISSING', '此计划由外部 Agent 选模型；切换到指定模型模式后，请重新保存计划。')
  return { ...quality }
}

/** Resolve defaults once when creating an immutable plan.
 * @param override User-requested quality targets, if supplied.
 * @param defaults Configured targets, video preference and direct-generation model defaults.
 * @param selection The provider's model-selection responsibility.
 * @param ceiling Maximum allowed resolution; omission retains the supplied targets.
 * @returns Targets appropriate to the active execution mode.
 */
export function resolveQuality(
  override: z.infer<typeof qualityOverrideSchema> | undefined, defaults: ExplicitQuality, selection: ModelSelection, ceiling?: 'hd' | 'fhd' | 'uhd',
): ProductionQuality {
  const ranks = { hd: 0, fhd: 1, uhd: 2 }
  if (ceiling && override && [override.videoResolution, override.imageResolution, override.exportResolution]
    .some(value => ranks[value] > ranks[ceiling])) {
    throw new MarketingError('QUALITY_CEILING', `当前清晰度上限为 ${ceiling}，请按上限重新规划。`)
  }
  const values = { ...defaults, ...override }
  if (ceiling) {
    if (ranks[values.videoResolution] > ranks[ceiling]) values.videoResolution = ceiling
    if (ranks[values.exportResolution] > ranks[ceiling]) values.exportResolution = ceiling
    if (ranks[values.imageResolution] > ranks[ceiling]) values.imageResolution = 'hd'
  }
  const quality = qualityForExecution(explicitQualitySchema.parse(values), selection)
  return selection === 'agent' ? agentQualitySchema.parse({ ...quality, preferredVideoModel: defaults.videoModel }) : quality
}

/** Render requested targets without implying that external generation has met them.
 * @param quality Frozen generation targets, absent only on historical plans.
 * @returns Chinese quality summary for chat, review and provider instructions.
 */
export function renderQuality(quality: ProductionQuality | undefined): string {
  if (!quality) return '画质：旧计划未指定；重新保存计划以应用当前画质设置。'
  const output = videoSizes[quality.exportResolution]
  if ('modelSelection' in quality) {
    const preference = quality.preferredVideoModel ? `视频模型偏好：优先使用 ${quality.preferredVideoModel}；具体能力和参数由 Pavo 画布 Agent 核对，整片使用原生音频。` : '图像与原生音画视频模型由 Pavo 画布 Agent 核对能力后选择，Harness 不指定模型。'
    return `画质目标：视频 ${videoSizes[quality.videoResolution].label}；导出 ${output.width}×${output.height}（${output.label}）；参考图 ${quality.imageResolution === 'hd' ? '2K' : '4K'}。${preference}`
  }
  return `视频模型：${quality.videoModel}；生成清晰度：${videoSizes[quality.videoResolution].label}（resolution=${quality.videoResolution}）；导出：${output.width}×${output.height}（${output.label}，非 auto）。参考图：${quality.imageModel}，${quality.imageResolution === 'hd' ? '2K' : '4K'}（resolution=${quality.imageResolution}）。`
}

/** Compile saved targets into instructions; actual output still needs media inspection.
 * @param quality Execution-mode-specific requested targets.
 * @returns Instructions delegating model selection when the provider owns it.
 */
export function renderQualityInstructions(quality: ProductionQuality): string {
  const selection = 'modelSelection' in quality
    ? `请自行查询当前可用能力，选择适合本片及画质目标的图像和原生音画视频模型，并决定对应生成参数。${quality.preferredVideoModel ? '优先采用上述视频模型生成一条完整原生音画视频；超出单次时长或无法达到目标时，先报告限制和缩短建议，不自行分段拼配音、换模型或降低清晰度。图像模型自行选择。' : 'Harness 未指定任何模型，无需用户替你选模型。'}`
    : '实际生成参数必须使用以上模型和清晰度，不得改用低配模型、低清档位或自动导出。'
  return `${renderQuality(quality)}\n${selection}不得放大低清素材冒充高清生成。核对参考图、分辨率和片段时长能力；无法达到画质目标时说明限制，不静默降级。商品主体和细节保持清晰合焦，避免雾化、过度虚化与运动模糊。交付时返回实际使用的模型、生成档位及成片像素尺寸，不能只依据提示词宣称已达到清晰度要求。`
}
