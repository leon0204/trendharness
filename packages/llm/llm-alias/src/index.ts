/** Business model aliases resolved into the existing DSH model runtime. */
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { LlmCallConfig, LlmCallControls, PreparedLlmCall, ModelModality } from '@deepseek-ai/dsh-llm'

/** A credential-free provider/model selection. */
export interface AliasTarget {
  /** Registered DSH adapter route. */
  provider: string
  /** Exact model identifier exposed by that adapter. */
  model: string
  /** Optional reasoning level supported by the selected model. */
  reasoningEffort?: string
}

/** Alias configuration read at the beginning of each resolution. */
export interface Config {
  /** Business names mapped to concrete, credential-free model selections. */
  aliases: Volatile<Record<string, AliasTarget>>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Resolves business names before the standard DSH model call. */
    llmAliases: LlmAliases
  }
}

/** Named selections; adapter connections, credentials, and retries remain DSH-owned. */
export class LlmAliases extends Service {
  static inject = ['llm']

  static Config = z.object({
    aliases: z.dict(z.object({
      provider: z.string().min(1).required(),
      model: z.string().min(1).required(),
      reasoningEffort: z.string().min(1),
    })).required().volatile(),
  })

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'llmAliases')
  }

  /**
   * Capture a detached selection. Unknown names fail without a fallback route.
   * Existing Agents keep their recorded model until explicitly reselected.
   * @param alias - exact configured business name.
   * @returns immutable provider/model selection for a new call or Agent.
   */
  resolve(alias: string): Readonly<LlmCallConfig> {
    const aliases = this.config.aliases.get()
    const target = Object.hasOwn(aliases, alias) ? aliases[alias] : undefined
    if (target === undefined) {
      throw new LlmError(`model alias "${alias}" is not configured`, 'UNKNOWN_MODEL_ALIAS')
    }
    if (alias.trim() === '' || target.provider.trim() === '' || target.model.trim() === ''
      || target.reasoningEffort?.trim() === '') {
      throw new LlmError(`model alias "${alias}" contains an empty selection`, 'INVALID_MODEL_ALIAS')
    }
    return Object.freeze({
      provider: target.provider,
      model: target.model,
      ...target.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(target.reasoningEffort) },
    })
  }

  /**
   * Prepare one call against a captured alias and adapter registration.
   * Caller controls override alias reasoning; required modalities fail before dispatch.
   * Cancellation and provider failures retain DSH's typed errors. No retries or fallback are added.
   * @param alias - configured business name.
   * @param controls - explicit call controls, without a provider/model override.
   * @param signal - cancellation passed to adapter resolution.
   * @param requiredInput - modalities the caller must deliver natively.
   * @returns DSH's one-shot prepared call; the caller supplies its config when streaming.
   */
  async prepare(
    alias: string,
    controls: LlmCallControls = {},
    signal?: AbortSignal,
    requiredInput: readonly ModelModality[] = [],
  ): Promise<PreparedLlmCall> {
    const target = this.resolve(alias)
    const prepared = await this.ctx.llm.prepareCall({ ...target, ...controls, provider: target.provider, model: target.model }, signal)
    for (const modality of requiredInput) {
      if (!prepared.inputModalities?.includes(modality)) {
        throw new LlmError(`model alias "${alias}" does not declare ${modality} input`, 'UNSUPPORTED_ALIAS_INPUT')
      }
    }
    return prepared
  }
}

export default LlmAliases
