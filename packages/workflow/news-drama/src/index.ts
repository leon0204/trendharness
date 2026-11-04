/** Independent editorial and production workflow for recurring life-topic short dramas. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-media-pavo'
import { dramaDomain, DramaRuntime } from './runtime.ts'
import { seriesSchema, type DramaSeries } from './plan.ts'
import { installTools } from './tools.ts'
import { workflowPrompt } from './prompt.ts'

/** Cordis plugin identity. */
export const name = 'news-drama'
/** The injected transport remains alive until this consumer drains its operations. */
export const inject = ['tools', 'agents', 'systemPrompt', 'storageDomain', 'userQuestions', 'pavoMedia']
/** Explicit editorial choices and generation policy for new Agents. */
export interface Config {
  /** Original cast, editorial defaults and production targets captured into each saved episode. */
  series: DramaSeries
  /** Live review policy for new generation; open reviews still require an answer. */
  requireConfirmation: Volatile<boolean>
  /** Tools available to new top-level short-drama Agents. */
  allowedTools: string[]
}
/** Configuration captures an original cast and bounded script duration. */
export const Config = z.object({
  requireConfirmation: z.boolean().required().volatile(), allowedTools: z.array(z.string().min(1)).min(1).required(),
  series: z.object({
    title: z.string().min(1).required(), audience: z.string().min(1).required(), promise: z.string().min(1).required(),
    cast: z.array(z.object({ id: z.union(['A', 'B']).required(), name: z.string().min(1).required(),
      appearance: z.string().min(1).required(), personality: z.string().min(1).required(),
      voice: z.string().min(1).required(),
      referenceFile: z.string().min(1),
    })).min(2).max(2).required(),
    requireReferenceImages: z.boolean(),
    defaultDurationSeconds: z.number().step(1).min(1).required(), minDurationSeconds: z.number().step(1).min(1).required(),
    maxDurationSeconds: z.number().step(1).min(1).required(),
    maxShotSeconds: z.number().step(1).min(1).required(),
    maxSpeechCharsPerSecond: z.number().min(1).required(),
    videoModelPreference: z.string().min(1).required(), videoResolution: z.union(['hd', 'fhd', 'uhd']).required(),
  }).required(),
})

/** Register script and production tools under this plugin's lifetime.
 * @param ctx Required host capabilities and effect scope.
 * @param config Explicit series, tool restrictions and review policy.
 * @returns Resolution when the journal and tools are ready.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const series = seriesSchema.parse(config.series)
  await ctx.effect(async () => {
    const domain = await ctx.storageDomain.open(dramaDomain)
    const runtime = new DramaRuntime(domain, ctx.pavoMedia, ctx.pavoMedia.identity, series)
    try {
      installTools(ctx, runtime, { series, requireConfirmation: config.requireConfirmation, allowedTools: config.allowedTools })
      ctx.on('agent/created', ({ agent }) => {
        if (agent.session.header.parentSession !== undefined) return
        agent.ctx.effect(() => agent.ctx.tools.restrict({ allow: config.allowedTools }))
        agent.ctx.effect(() => agent.ctx.systemPrompt.section({ name: 'news-drama:workflow', order: 0, complete: true, text: workflowPrompt }))
      })
    } catch (error) {
      await runtime.dispose()
      await domain.close()
      throw error
    }
    return async () => { await runtime.dispose(); await domain.close() }
  })
}
