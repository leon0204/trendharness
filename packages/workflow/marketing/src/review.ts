/** Exact pre-dispatch inputs and saved generation targets; actual outputs require verification. */
import type { PavoConfig } from './media.ts'
import { renderDuration, renderProductionPrompt, type MarketingPlan } from './plan.ts'
import { qualityForExecution, renderQuality } from './quality.ts'

/** Inputs known before uploading references or creating a remote project. */
export interface GenerationPreview {
  plan: MarketingPlan
  target: { environment: string; apiUrl: string; webUrl: string; projectWebUrl: string }
  requireConfirmation: boolean
  canvasId: string | null
  mode: 'canvas-agent'
  references: { role: string; source: string }[]
  prompt: string
  providerSelected: string[]
}

/** Capture the exact prompt and ordered material identities without contacting Pavo.
 * @param plan Immutable plan selected in this conversation.
 * @param config Resolved CLI deployment; credentials and local stores are excluded.
 * @param requireConfirmation Whether new generation requires a native user decision.
 * @param product Product attachment id or authorized path.
 * @param canvasId Explicit destination, or omission to create after confirmation.
 * @returns Preview of the submitted instructions, with unresolved external choices named.
 */
export function generationPreview(
  plan: MarketingPlan, config: PavoConfig, requireConfirmation: boolean, product: string, canvasId?: string,
): GenerationPreview {
  return {
    plan,
    target: { environment: config.environment, apiUrl: config.apiUrl,
      webUrl: config.webUrl, projectWebUrl: config.projectWebUrl ?? config.webUrl },
    requireConfirmation, canvasId: canvasId ?? null, mode: 'canvas-agent',
    references: [{ role: 'product', source: product }, ...plan.actors.flatMap(actor => actor.referenceAttachmentId === undefined ? [] : [{ role: `actor-${actor.id} (${actor.name ?? actor.id})`, source: actor.referenceAttachmentId }])],
    prompt: renderProductionPrompt(plan, 'agent'),
    providerSelected: ['image/video/audio model', 'model-specific generation parameters', 'voice and audio settings', 'transitions and composition', 'generated reference images and upload URLs'],
  }
}

/** Format the native review card; JSON preserves exact text even when source material contains Markdown.
 * @param preview Frozen inputs for this generation attempt.
 * @returns Reviewable Markdown with the complete production prompt and saved plan.
 */
export function renderGenerationReview(preview: GenerationPreview): string {
  const json = JSON.stringify(preview, null, 2)
  const fence = '`'.repeat(Math.max(3, ...(json.match(/`+/g) ?? []).map(run => run.length + 1)))
  const cell = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ')
  return [
    '# 生成前参数预览',
    `方案版本：${preview.plan.id}`,
    `目标 API：${preview.target.apiUrl}\n\n项目网页：${preview.target.projectWebUrl}`,
    `模式：外部 Pavo 画布 Agent。${preview.requireConfirmation ? '确认后才会上传素材、创建项目并提交生成。' : '预览确认已关闭；执行 generate 将直接提交。'}关闭此预览不会提交任务。`,
    `视频：${preview.plan.durationSeconds} 秒，${preview.plan.aspectRatio}，${preview.plan.shots.length} 个剪辑镜头。素材顺序：${preview.references.map(item => item.role).join(' → ')}。`,
    renderDuration(preview.plan),
    renderQuality(preview.plan.quality === undefined ? undefined : qualityForExecution(preview.plan.quality, 'agent')),
    `场景：${preview.plan.scene}\n\n角色：${preview.plan.actors.map(actor => `${actor.id} · ${actor.name ?? actor.appearance}`).join('；')}`,
    ...(preview.plan.version === 2 ? [
      `创意：${preview.plan.creative.concept}\n\n开头：${preview.plan.creative.hook.title}；亮点：${preview.plan.creative.highlights.map(entry => entry.title).join('、')}。`,
      ['| 旁白时间（秒） | 连续口播 / 字幕 |', '| --- | --- |', ...preview.plan.creative.narration.map(segment => `| ${segment.startSeconds}–${segment.endSeconds} | ${cell(segment.text)} |`)].join('\n'),
      ['| 画面时间（秒） | 源片段 / 取用起点 | 动作 |', '| --- | --- | --- |', ...preview.plan.shots.map(shot => `| ${shot.startSeconds}–${shot.startSeconds + shot.durationSeconds} | ${cell(shot.clipId)} / ${shot.sourceStartSeconds}s | ${cell(shot.action)} |`)].join('\n'),
      `将 ${preview.plan.creative.clips.length} 组画面设计合并进一次原生音画生成，解说随视频生成；动作接续要求：${preview.plan.creative.continuity.join('；')}。这是向外部 Agent 提出的执行要求，尚未验证成片。`,
    ] : [
      ['| 时间（秒） | 角色 | 台词 | 动作 |', '| --- | --- | --- | --- |', ...preview.plan.shots.map(shot =>
        `| ${shot.startSeconds}–${shot.startSeconds + shot.durationSeconds} | ${shot.speaker} | ${cell(shot.dialogue)} | ${cell(shot.action)} |`)].join('\n'),
      '此旧版方案的镜头与台词将在同一次原生音画视频请求中执行。',
    ]),
    '以上是生成目标，尚未核验实际成片。模型、实际生成参数、音色及合成工具由外部 Agent 核对能力后选择。',
    `完整输入（包括场景、角色、每句台词、分镜与实际发送的 prompt）：\n\n${fence}json\n${json}\n${fence}`,
  ].join('\n\n')
}
