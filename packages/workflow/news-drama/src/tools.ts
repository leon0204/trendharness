/** Logged script, preview and media tools; generic cards retain exact saved fields and output URLs. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-media-postprocess'
import type {} from '@deepseek-ai/dsh-working-directory'
import { briefSchema, DramaError, productionPrompt, subtitleCues, type DramaPlanId } from './plan.ts'
import type { DramaRuntime, DramaJob } from './runtime.ts'
import type { Config } from './index.ts'

const output = { schema: { type: 'string' }, render: (_args: object, value: string) => [{ type: 'text' as const, text: value }] } as const
function owner(exec: ToolRunContext) {
  if (!exec.agent) throw new DramaError('NO_SESSION', '请在对话中制作短剧。')
  return exec.agent
}
function publicJob(planId: DramaPlanId, job: DramaJob | undefined) {
  if (!job) return { planId, state: 'not_submitted' }
  return { planId, operationId: job.operationId, canvasId: job.canvasId, ...job.receipt,
    qualityReviewed: false, finalVideoAssembled: null }
}

/** Install script discovery, persistence and reviewed media operations.
 * @param ctx Tool scope and injected services.
 * @param runtime Conversation-owned scripts and media journal.
 * @param config Captured series defaults and confirmation policy.
 */
export function installTools(ctx: Context, runtime: DramaRuntime, config: Config): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'drama_catalog',
    description: 'Read the recurring short-drama series, configured cast, audience and timing limits before writing. One topic is enough. Choose one strong everyday conflict and a complete payoff. News-inspired scripts require read source material; a fictional everyday theme does not require a news claim. No follower growth is guaranteed.',
    parameters: {}, output,
    execute: () => Promise.resolve(JSON.stringify({ series: config.series, requireConfirmation: config.requireConfirmation.get(),
      directions: ['消费与省钱', '打工与下班', '科技进入家庭'],
      episodeStructure: ['开场冲突', '人物行动与升级', '转折', '完整结果'],
      sourcePolicy: '新闻来源必须包含发布日期、原文片段和事实关联；虚构故事不冒充当天新闻。',
      generation: '保存、预览不生成视频；生成使用配置的确认策略。' })),
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'drama_plan',
    description: 'Save one complete short-drama episode. Separate sourced news facts from invented dialogue. The backend validates references, story beats, duration and speaking speed. Returns the exact saved script, publishing draft; this does not generate or publish video. Revised content creates a new plan. Use the catalog duration when the user did not specify one.',
    parameters: {
      mode: { type: 'string', enum: ['fiction', 'news-inspired'], required: true },
      topic: { type: 'string', required: true }, title: { type: 'string', required: true }, angle: { type: 'string', required: true },
      audiencePayoff: { type: 'string', required: true, description: 'Specific amusement, recognition or insight offered by this episode.' },
      followReason: { type: 'string', required: true, description: 'Why viewers might return for these characters; not a guaranteed growth claim.' },
      caption: { type: 'string', required: true }, commentQuestion: { type: 'string', required: true },
      sources: { type: 'array', required: true, description: 'Empty for fiction. News sources must be read; include a short supporting excerpt and actual publication date.', items: {
        type: 'object', additionalProperties: false, properties: { title: { type: 'string', required: true }, url: { type: 'string', required: true },
          publishedDate: { type: 'string', required: true, description: 'Publication date in YYYY-MM-DD format.' }, excerpt: { type: 'string', required: true } } } },
      facts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        text: { type: 'string', required: true }, sourceIndex: { type: 'number', required: true, description: 'Zero-based index in sources.' },
      } } },
      unknowns: { type: 'array', required: true, items: { type: 'string' } },
      shots: { type: 'array', required: true, description: '4–12 shots in edit order; first hook, last payoff, including conflict and turn.', items: {
        type: 'object', additionalProperties: false, properties: {
          beat: { type: 'string', enum: ['hook', 'conflict', 'turn', 'payoff'], required: true },
          durationSeconds: { type: 'number', required: true }, action: { type: 'string', required: true },
          speaker: { type: 'string', enum: ['A', 'B', 'none'], required: true }, dialogue: { type: 'string', required: true },
          factIndices: { type: 'array', required: true, items: { type: 'number' }, description: 'Zero-based fact indices used in this shot; empty for fictional events.' },
        },
      } },
    }, output,
    async execute(args, exec) {
      const plan = await runtime.prepare(owner(exec).id, briefSchema.parse(args))
      return JSON.stringify({ state: 'planned', plan, sourceVerification: '来源由调用方提供，本工具未独立核实；虚构对白不是当事人原话。' })
    },
  })))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'drama_media',
    description: 'Preview the exact saved short-drama production prompt, generate after the configured review, read status, or resume the original operation. Preview and status have no external calls. Never resubmit an uncertain job. Subtitles uses the saved dialogue timing on one returned video, without another generation; it does not verify speech alignment. Provider completion does not establish final assembly or publication quality.',
    parameters: {
      action: { type: 'string', enum: ['preview', 'generate', 'status', 'resume', 'subtitles'], required: true },
      plan_id: { type: 'string', required: true },
      video_url: { type: 'string', description: 'Exact returned video URL; required for subtitles when the job returned multiple videos.' },
    }, output,
    async execute(args, exec) {
      const agent = owner(exec)
      const id = brandString<DramaPlanId>(args.plan_id)
      const plan = runtime.plan(agent.id, id)
      if (args.action === 'status') return JSON.stringify(publicJob(id, runtime.status(agent.id, id)))
      if (args.action === 'resume') return JSON.stringify(publicJob(id, await runtime.resume(agent.id, id, exec.signal)))
      if (args.action === 'subtitles') {
        const job = runtime.status(agent.id, id)
        const videos = job?.receipt.outputs.filter(item => item.mimeType.startsWith('video/')) ?? []
        if (!videos.length) throw new DramaError('NO_VIDEO', '任务尚无视频产物，请先恢复查询原任务。')
        const url = args.video_url === undefined && videos.length === 1 ? videos[0]?.url : args.video_url
        if (url === undefined) return JSON.stringify({ state: 'needs_video_selection', videos })
        if (!videos.some(item => item.url === url)) throw new DramaError('VIDEO_NOT_IN_JOB', '请选择此任务返回的视频地址。')
        const postprocess = ctx.get('mediaPostprocess')
        const workingDirectory = ctx.get('workingDirectory')
        if (!postprocess || !workingDirectory) throw new DramaError('SUBTITLE_PLUGIN_UNAVAILABLE', '请启用视频后处理和工作目录插件；无需重新生成视频。')
        const cwd = await workingDirectory.ensure(agent, exec.signal)
        return JSON.stringify(await postprocess.render(agent.id, cwd, {
          source: { kind: 'url', url }, cues: subtitleCues(plan), offsetSeconds: 0, sourceReference: id,
        }, exec.signal))
      }
      const preview = { planId: id, plan, destination: ctx.pavoMedia.destination,
        requireConfirmation: config.requireConfirmation.get(), productionPrompt: productionPrompt(plan) }
      if (args.action === 'preview') return JSON.stringify({ state: 'preview', ...preview })
      try {
        const job = await runtime.generate(agent.id, id, exec.signal, async (signal) => {
          if (!config.requireConfirmation.get()) return
          const approve = '确认并生成'
          const response = await ctx.userQuestions.ask({ agent, signal, questions: [{
            id: 'drama-generation', header: '短剧生成', question: '确认短剧方案并提交制作？',
            detail: `# ${plan.title}\n\n${plan.durationSeconds} 秒 · ${plan.series.title}\n\n目标：${preview.destination.environment} · ${preview.destination.apiUrl}\n\n${preview.productionPrompt}`,
            options: [{ label: approve, description: '提交 Pavo 制作视频，可能消耗平台额度。' }, { label: '继续修改', description: '保存剧本，暂不提交视频制作。' }],
            intent: { kind: 'plan-review', approve },
          }] })
          const answers = response.answers.filter(item => item.id === 'drama-generation')
          const answer = answers[0]
          if (answers.length !== 1 || !answer || answer.selected.length !== 1
            || answer.selected[0] !== approve || answer.custom !== undefined) {
            throw new DramaError('GENERATION_DECLINED', '方案已保存，尚未提交视频制作。')
          }
        })
        return JSON.stringify(publicJob(id, job))
      } catch (error) {
        if (error instanceof DramaError && error.code === 'GENERATION_DECLINED' || error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') {
          exec.concludeTurn()
          return JSON.stringify({ planId: id, state: 'not_submitted', message: '方案已保存，尚未提交视频制作。' })
        }
        throw error
      }
    },
  })))
}
