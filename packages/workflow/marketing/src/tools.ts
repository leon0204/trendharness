/** Model-facing marketing tools; generic result cards retain the exact plan and provider receipt. */
import { extname } from 'node:path'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-attachment'
import type { MarketingPlanId } from './plan.ts'
import { briefSchema, renderDuration, templates } from './plan.ts'
import { MarketingError, parseCanvasId } from './media.ts'
import type { MarketingRuntime } from './runtime.ts'
import type { MarketingJob } from './storage.ts'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import type { Config } from './index.ts'
import { generationPreview, renderGenerationReview } from './review.ts'
import type { MarketingImages } from './images.ts'
import { creativeCatalog } from './creative.ts'
import type {} from '@deepseek-ai/dsh-media-postprocess'
import { resolveMarketingSubtitles } from './subtitles.ts'
import { resolveQuality, renderQuality } from './quality.ts'

const jsonOutput = {
  schema: { type: 'string' },
  render: (_args: object, value: string) => [{ type: 'text' as const, text: value }],
} as const

function owner(exec: ToolRunContext) {
  if (!exec.agent) throw new MarketingError('NO_SESSION', 'Marketing tools require an active conversation')
  return exec.agent
}

function publicJob(planId: MarketingPlanId, job: MarketingJob | undefined) {
  if (!job) return { planId, state: 'not_submitted' }
  return { planId, operationId: job.operationId, canvasId: job.canvasId, ...job.receipt,
    qualityReviewed: false, finalVideoAssembled: null }
}

/** Install tools; model-visible input and results are persisted by the ordinary tool pipeline.
 * @param ctx Plugin effect scope with tools and authorized filesystem access.
 * @param runtime Durable marketing operations.
 * @param config Resolved upload limits, provider and pre-generation review policy.
 * @param images Recovered conversation-owned uploaded image references.
 */
export function installTools(ctx: Context, runtime: MarketingRuntime, config: Config, images: MarketingImages): void {
  const { maxReferenceBytes } = config
  async function materializeImage(id: string, stem: string, directory: string, exec: ToolRunContext): Promise<string> {
    const image = images.inSession(owner(exec).session).find(ref => ref.attachmentId === id || ref.attachmentId === `sha256:${id}`)
    if (!image) throw new MarketingError('IMAGE_NOT_IN_SESSION', `Upload the ${stem} image to this conversation first`)
    if (image.bytes > maxReferenceBytes) throw new MarketingError('IMAGE_TOO_LARGE', `Choose a smaller ${stem} image`)
    const stored = await ctx.attachments.readImage(image, exec.signal)
    const extension = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[stored.ref.mediaType]
    const file = join(directory, `${stem}${extension}`)
    await writeFile(file, stored.data, { mode: 0o600, flag: 'wx' })
    const processPath = ctx.fs.processPathFromHostPath(file)
    if (!processPath) throw new MarketingError('MEDIA_FILESYSTEM', 'Pavo CLI must share the host attachment filesystem')
    return processPath
  }
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'marketing_catalog',
    description: 'Read opening techniques and content highlights before designing a marketing video. These entries are creative guidance, not verified product facts. Reuse explicit user preferences or a supplied reference direction; otherwise select a suitable opening and highlights automatically from the product. Missing creative preferences do not block planning. Offer a choice only when the user asks to choose or compare. Choosing a direction never authorizes external generation.',
    parameters: {}, output: jsonOutput,
    execute() { const quality = resolveQuality(undefined, config.quality.get(), runtime.modelSelection, config.resolutionCeiling)
      const duration = config.defaultDurationSeconds.get()
      return Promise.resolve(JSON.stringify({ ...creativeCatalog, modelSelection: runtime.modelSelection,
        planningSummary: `默认规划：未指定时长时以 ${duration} 秒成片为目标，9:16 竖屏，商品为主，一条原生音画视频。开头、亮点和场景自动选择，可通过对话修改；全部画面和台词在同一次生成中执行，不独立生成 TTS。`,
        quality, qualitySummary: renderQuality(quality), limits: {
          defaultDurationSeconds: duration, maxDurationSeconds: config.maxDurationSeconds, resolutionCeiling: config.resolutionCeiling,
          minShotSeconds: config.minShotSeconds,
          maxShotSeconds: config.maxShotSeconds, maxSpeechCharsPerSecond: config.maxSpeechCharsPerSecond,
        } })) },
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'marketing_templates',
    description: 'List marketing video recipes before planning. Recipes specify cast and setting; their six beats apply only to legacy plans. Directed creative plans use their own edited timeline. Selecting a recipe does not generate or pay for media.',
    parameters: {}, output: jsonOutput,
    execute() { return Promise.resolve(JSON.stringify(templates)) },
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'marketing_plan',
    description: 'Prepare and persist a marketing production plan without generating media. For new video requests supply creative (automatically selected catalog hook/highlights, concept, source clips, edit ranges, native speech and sound), and OMIT dialogue entirely. One product image is sufficient: infer creative choices and write all production parameters yourself; do not ask the user to fill them in. Without creative this uses the legacy six-shot recipe and optional six dialogue lines. Understand material with analyze_image; use marketing_catalog and existing user choices before planning. Present the saved plan exactly. Facts must be [{text,source,confirmed:false}]; screenshots do not verify offers. Preserve unknown conditions. Named actors require identityMode=reference with a photo attachment from this conversation, or fictional only if the user chose invented appearances. Do not use the product image as an actor photo. Ask for missing photos in a normal reply. Scene/cast choices and this saved plan do not approve media generation.',
    parameters: {
      template: { type: 'string', enum: ['food-duo-table', 'food-duo-home', 'product-showcase'], required: true },
      product: { type: 'string', required: true },
      quality: { type: 'object', description: 'Optional explicit user quality override. Omit to capture configured defaults from marketing_catalog. In canvas Agent mode supply only quality targets; the external Agent chooses models.', additionalProperties: false, properties: {
        ...runtime.modelSelection === 'explicit' ? { videoModel: { type: 'string', required: true }, imageModel: { type: 'string', required: true } } : {},
        videoResolution: { type: 'string', enum: ['hd', 'fhd', 'uhd'], required: true },
        imageResolution: { type: 'string', enum: ['hd', 'uhd'], required: true },
        exportResolution: { type: 'string', enum: ['hd', 'fhd', 'uhd'], required: true },
      } },
      facts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        text: { type: 'string', required: true }, source: { type: 'string', required: true },
        confirmed: { type: 'boolean', const: false, required: true, description: 'Must be false. Reading a screenshot does not verify an offer.' },
      } } },
      unknowns: { type: 'array', required: true, items: { type: 'string' } },
      scene: { type: 'string' },
      actors: { type: 'array', description: 'Optional; omit to use the template cast.', items: { type: 'object', additionalProperties: false, properties: {
        appearance: { type: 'string', required: true }, wardrobe: { type: 'string', required: true },
        name: { type: 'string', description: 'User-provided character name; preserve it exactly.' },
        kind: { type: 'string', enum: ['human', 'character'], description: 'human for adult people; character for cartoon or mascot designs. Preserve uploaded character designs instead of turning them into people.' },
        identityMode: { type: 'string', enum: ['fictional', 'reference'], description: 'Required for named characters. reference uses a supplied photo; fictional requires the user to choose an invented appearance.' },
        referenceAttachmentId: { type: 'string', description: 'Required for reference mode. Exact sha256: attachment id of this character photo from the current conversation.' },
      } } },
      durationSeconds: { type: 'number', description: 'Optional exact finished duration requested by the user. Otherwise design edits to total the defaultDurationSeconds returned by marketing_catalog and omit this field. The backend derives the saved duration from those edits, not from the sum of source clips.' },
      dialogue: { type: 'array', description: 'Optional six short lines, no speaker prefixes. At 30 seconds, at most 25 characters per line including punctuation. Omit to use the template dialogue. Do not add unsupported claims.', items: { type: 'string' } },
      creative: { type: 'object', description: 'Use for new videos, including image-only requests. Overrides the legacy six-shot structure. Keep scene/cast from the chosen template. Separate continuous narration from edited shots and source generation clips; do not also supply dialogue.', additionalProperties: false, properties: {
        hook: { type: 'string', required: true, description: 'Opening id from marketing_catalog.' },
        highlights: { type: 'array', required: true, items: { type: 'string' }, description: 'One to three highlight ids from marketing_catalog.' },
        concept: { type: 'string', required: true, description: 'Chosen video concept and viewing progression.' },
        referenceNotes: { type: 'string', required: true, description: 'Observed reference techniques and their source. If no reference video was analyzed, state that the concept comes from the product image and built-in catalog. Do not invent observations. Separate reference recipe/claims from product facts.' },
        narration: { type: 'array', required: true, description: 'Timed segments of one continuous narration; subtitle text matches. At most the configured characters/second (default 5), including punctuation.', items: { type: 'object', additionalProperties: false, properties: {
          startSeconds: { type: 'number', required: true }, endSeconds: { type: 'number', required: true }, text: { type: 'string', required: true },
        } } },
        clips: { type: 'array', required: true, description: 'Source generation clips; one clip can supply several edited shots. Check external duration capability before execution.', items: { type: 'object', additionalProperties: false, properties: {
          id: { type: 'string', required: true }, durationSeconds: { type: 'number', required: true }, prompt: { type: 'string', required: true },
          continuityIn: { type: 'string', required: true, description: 'Visual starting state: cup position, liquid level, hand and utensil. Not a timestamp.' },
          continuityOut: { type: 'string', required: true, description: 'Visual ending state that the next clip continues. Not a timestamp.' },
        } } },
        edits: { type: 'array', required: true, description: 'Ordered final shots. Durations sum to durationSeconds. Each source range must fit its clip; shots may cross narration segments.', items: { type: 'object', additionalProperties: false, properties: {
          title: { type: 'string', required: true }, durationSeconds: { type: 'number', required: true }, action: { type: 'string', required: true },
          clipId: { type: 'string', required: true }, sourceStartSeconds: { type: 'number', required: true },
        } } },
        continuity: { type: 'array', required: true, items: { type: 'string' }, description: 'Product, ingredient state, cast, scene and action continuity requirements.' },
        sound: { type: 'object', required: true, additionalProperties: false, properties: {
          voice: { type: 'string', required: true }, ambience: { type: 'string', required: true }, music: { type: 'string', required: true },
        } },
      } },
    },
    output: jsonOutput,
    async execute(args, exec) {
      const brief = briefSchema.parse(args)
      const agent = owner(exec)
      const uploaded = new Set(images.inSession(agent.session).map(ref => ref.attachmentId))
      for (const actor of brief.actors ?? []) {
        if (actor.referenceAttachmentId && !uploaded.has(actor.referenceAttachmentId)) throw new MarketingError('IMAGE_NOT_IN_SESSION', `Upload the photo for ${actor.name ?? 'this character'} to this conversation first`)
      }
      const plan = await runtime.prepare(agent.id, brief)
      return JSON.stringify({ ...plan, durationSummary: renderDuration(plan), qualitySummary: renderQuality(plan.quality) })
    },
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'marketing_media',
    description: 'Preview, generate, inspect or resume a saved marketing plan through Pavo canvas Agent. Both preview and generate require exactly one attachment_id or reference_file. preview performs no external calls and returns the exact production prompt, material bindings and endpoint. generate enforces the configured native user confirmation before uploads or project creation; the model cannot approve it. generate is paid: use when the user requested generation, with an attachment_id from this conversation or an authorized reference_file. The backend creates a project automatically; canvas_uuid is optional. Repeated generate returns its saved receipt, never retries. resume recovers the same operation. Show exact review questions for needs_input; this tool never approves them. generated means assets exist, not final editing or quality approval. Return the actual projectUrl and output video links to the user. In canvas Agent mode the saved quality includes resolution goals and a configured video model preference; Pavo checks capabilities and chooses actual models and parameters, reporting any departure from that preference. Do not ask users to choose replacement models. Verify actual output dimensions before claiming HD. When the user requests subtitles, use action=subtitles: it reads exact saved narration and times and calls the independent local media-postprocess plugin. No image attachment or new Pavo generation is needed. If several videos exist, pass the user-selected video_url or show the returned selection. Present the resulting videoFile and subtitleFile; do not claim audio alignment was verified.',
    parameters: {
      action: { type: 'string', enum: ['preview', 'generate', 'status', 'resume', 'subtitles'], required: true },
      plan_id: { type: 'string', required: true, description: 'Plan id returned by marketing_plan in this conversation.' },
      video_url: { type: 'string', description: 'For subtitles only: select one video URL from this plan output. Omit when there is only one video.' },
      offset_seconds: { type: 'number', description: 'For subtitles only: uniform caption time adjustment; positive delays captions, default zero.' },
      canvas_uuid: { type: 'string', description: 'Optional existing Pavo canvas UUID. Omit to create a dedicated project.' },
      attachment_id: { type: 'string', description: 'Id of an image already uploaded to this conversation, including sha256: or its displayed 64-character digest. It will be uploaded to Pavo; prefer this for web uploads.' },
      reference_file: { type: 'string', description: 'Authorized JPEG, PNG or WebP product image path. Supply this or attachment_id, not both.' },
    },
    output: jsonOutput,
    async execute(args, exec) {
      const agent = owner(exec)
      const plan = brandString<MarketingPlanId>(args.plan_id)
      if (args.action === 'status') return JSON.stringify(publicJob(plan, runtime.status(agent.id, plan)))
      if (args.action === 'resume') return JSON.stringify(publicJob(plan, await runtime.resume(agent.id, plan, exec.signal)))
      if (args.action === 'subtitles') {
        const input = resolveMarketingSubtitles(runtime.plan(agent.id, plan), runtime.status(agent.id, plan), args.video_url)
        if (input.videoUrl === undefined) return JSON.stringify({ state: 'needs_video_selection', planId: plan,
          videos: input.candidates, message: '本次任务有多个视频，请让用户选择需要加字幕的视频。' })
        const postprocess = ctx.get('mediaPostprocess')
        if (!postprocess) throw new MarketingError('SUBTITLE_PLUGIN_UNAVAILABLE', '请启用视频后处理插件后重试；无需重新生视频。')
        const offsetSeconds = args.offset_seconds ?? 0
        if (!Number.isFinite(offsetSeconds) || Math.abs(offsetSeconds) > 3600) throw new MarketingError('SUBTITLE_OFFSET', '字幕偏移必须是 -3600 到 3600 之间的秒数。')
        const cwd = await ctx.workingDirectory.ensure(agent, exec.signal)
        return JSON.stringify(await postprocess.render(agent.id, cwd, { source: { kind: 'url', url: input.videoUrl },
          cues: input.cues, offsetSeconds, sourceReference: plan }, exec.signal))
      }
      const existing = runtime.status(agent.id, plan)
      if (existing && args.action !== 'preview') return JSON.stringify(publicJob(plan, existing))
      const canvas = args.canvas_uuid === undefined ? undefined : parseCanvasId(args.canvas_uuid)
      if (Boolean(args.attachment_id) === Boolean(args.reference_file)) throw new MarketingError('MEDIA_INPUT', 'Supply one image attachment_id or reference_file')
      const directory = await mkdtemp(join(tmpdir(), 'trend-marketing-'))
      try {
        let productFile: string
        if (args.attachment_id) productFile = await materializeImage(args.attachment_id, 'product', directory, exec)
        else {
          if (!args.reference_file) throw new MarketingError('MEDIA_INPUT', 'Supply a product image')
          if (!['.jpg', '.jpeg', '.png', '.webp'].includes(extname(args.reference_file).toLowerCase())) throw new MarketingError('IMAGE_TYPE', 'Choose a JPEG, PNG or WebP product image')
          const cwd = await ctx.workingDirectory.ensure(agent, exec.signal)
          const target = await ctx.fs.resolve(args.reference_file, { cwd, signal: exec.signal })
          await ctx.fs.readBytes(target, exec.signal, maxReferenceBytes)
          productFile = ctx.fs.processPath(target)
        }
        const actors = []
        for (const actor of runtime.plan(agent.id, plan).actors) {
          if (actor.referenceAttachmentId === undefined) continue
          const productId = args.attachment_id?.replace(/^sha256:/, '')
          if (actor.referenceAttachmentId === `sha256:${productId}`) {
            throw new MarketingError('ACTOR_REFERENCE_IS_PRODUCT', 'Choose a character photo, not the product screenshot')
          }
          actors.push({ actorId: actor.id, attachmentId: actor.referenceAttachmentId,
            file: await materializeImage(actor.referenceAttachmentId, `actor-${actor.id}`, directory, exec) })
        }
        const preview = generationPreview(runtime.plan(agent.id, plan), config.pavo, config.requireConfirmation.get(),
          args.attachment_id === undefined ? productFile : `sha256:${args.attachment_id.replace(/^sha256:/, '')}`, canvas)
        if (args.action === 'preview') return JSON.stringify({ state: 'preview', ...preview })
        try {
          const result = await runtime.generate(agent.id, plan, canvas, { productFile, actors }, exec.signal, async (signal) => {
            if (!preview.requireConfirmation) return
            const approve = '确认并生成'
            const answer = await ctx.userQuestions.ask({
              questions: [{ id: 'marketing-generation', header: '生成前确认', question: '确认这些参数并提交到 Pavo？',
                detail: renderGenerationReview(preview), options: [
                  { label: approve, description: '上传参考素材并提交生成，外部平台可能消耗额度。' },
                  { label: '暂不生成', description: '保留计划，可继续修改参数。' },
                ], intent: { kind: 'plan-review', approve } }],
              agent, signal,
            })
            const answers = answer.answers.filter(item => item.id === 'marketing-generation')
            const choice = answers.length === 1 ? answers[0] : undefined
            if (choice?.selected.length !== 1 || choice.selected[0] !== approve || choice.custom !== undefined) {
              throw new MarketingError('GENERATION_DECLINED', choice?.custom ?? '用户选择暂不生成；参数保留，尚未上传素材或创建项目')
            }
          })
          return JSON.stringify({ ...publicJob(plan, result), preview })
        } catch (error) {
          if (error instanceof MarketingError && error.code === 'GENERATION_DECLINED'
            || error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') {
            exec.concludeTurn()
            return JSON.stringify({ planId: plan, state: 'not_submitted', code: error.code, message: error.message, preview })
          }
          throw error
        }
      } finally { await rm(directory, { recursive: true, force: true }) }
    },
  })))
}
