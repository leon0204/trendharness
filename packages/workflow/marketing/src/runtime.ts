/** Per-conversation plans and single-dispatch media operations, with drain-before-storage-close teardown. */
import { PavoMediaError } from '@deepseek-ai/dsh-media-pavo'
import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MarketingError } from './media.ts'
import type { MediaCanvasId, MediaOperationId, MediaProvider, MediaReceipt, MediaReferences } from './media.ts'
import { qualityForExecution, type ModelSelection } from './quality.ts'
import { renderProductionPrompt, resolvePlan } from './plan.ts'
import type { MarketingBrief, MarketingPlan, MarketingPlanId, PlanLimits } from './plan.ts'
import type { marketingDomain, MarketingJob, MarketingRecordKey } from './storage.ts'

function recordKey(owner: SessionId, plan: MarketingPlanId): MarketingRecordKey {
  return brandString<MarketingRecordKey>(JSON.stringify([owner, plan]))
}

/** Domain consumer; a saved plan gets at most one paid submission, including after restart. */
export class MarketingRuntime {
  private readonly stopping = new AbortController()
  private readonly pending = new Map<MarketingRecordKey, Promise<MarketingJob>>()

  constructor(
    private readonly domain: Domain<typeof marketingDomain>, private readonly provider: MediaProvider,
    private readonly providerIdentity: string, private readonly limits: PlanLimits,
  ) {}

  /** The active provider owns this choice; tool callers cannot override it. */
  get modelSelection(): ModelSelection { return this.provider.modelSelection }

  /** Resolve and persist a draft before exposing it to the model.
   * @param owner Current conversation.
   * @param brief Validated creative inputs.
   * @returns The immutable resolved plan.
   */
  async prepare(owner: SessionId, brief: MarketingBrief): Promise<MarketingPlan> {
    this.stopping.signal.throwIfAborted()
    const plan = resolvePlan(brief, this.limits, this.modelSelection)
    await this.domain.table('plans').put(recordKey(owner, plan.id), plan)
    await this.domain.table('selected_plans').put(owner, plan.id)
    return plan
  }

  /** Read only a job owned by the current conversation.
   * @param owner Current conversation.
   * @param planId Previously returned plan id.
   * @returns The saved dispatch receipt, when a dispatch has been reserved.
   */
  status(owner: SessionId, planId: MarketingPlanId): MarketingJob | undefined {
    this.plan(owner, planId)
    return this.domain.table('jobs').get(recordKey(owner, planId))
  }

  /** Reserve before dispatch; repeated calls reuse the receipt without submitting again.
   * @param owner Current conversation.
   * @param planId Exact immutable plan to generate.
   * @param canvasId Destination canvas.
   * @param references Authorized product and character files, matched to the saved plan.
   * @param signal Cancellation of this bounded wait only.
   * @param review Required pre-dispatch review; rejection stops all provider calls. The caller applies its configured review policy.
   * @returns The persisted provider receipt.
   */
  generate(
    owner: SessionId, planId: MarketingPlanId, canvasId: MediaCanvasId | undefined, references: MediaReferences, signal: AbortSignal,
    review: (signal: AbortSignal) => Promise<void>,
  ): Promise<MarketingJob> {
    return this.exclusive(recordKey(owner, planId), async () => {
      const plan = this.plan(owner, planId)
      const jobs = this.domain.table('jobs')
      const key = recordKey(owner, planId)
      const existing = jobs.get(key)
      if (existing) {
        if (canvasId !== undefined && existing.canvasId !== canvasId) throw new MarketingError('PLAN_ALREADY_SUBMITTED', 'This plan already has a generation; use its saved canvas or create a revised plan')
        return existing
      }
      const requireCurrent = () => {
        const selected = this.domain.table('selected_plans').get(owner)
        if (selected !== undefined && selected !== planId) {
          throw new MarketingError('STALE_PLAN', `Generate the latest prepared plan ${selected}; ${planId} was superseded. No media was submitted`)
        }
      }
      requireCurrent()
      if (!plan.quality) throw new MarketingError('PLAN_QUALITY_MISSING', '此旧计划未指定画质，请重新保存计划后生成；已有任务仍可恢复。')
      if (this.limits.maxDurationSeconds !== undefined && plan.durationSeconds > this.limits.maxDurationSeconds) throw new MarketingError('PLAN_LIMIT_CHANGED', '此旧计划超过当前时长上限，请重新保存计划；已有任务仍可恢复。')
      const ceiling = this.limits.resolutionCeiling
      const ranks = { hd: 0, fhd: 1, uhd: 2 }
      if (ceiling && [plan.quality.videoResolution, plan.quality.imageResolution, plan.quality.exportResolution]
        .some(value => ranks[value] > ranks[ceiling])) {
        throw new MarketingError('PLAN_LIMIT_CHANGED', '此旧计划超过当前清晰度上限，请重新保存计划；已有任务仍可恢复。')
      }
      const quality = qualityForExecution(plan.quality, this.modelSelection)
      const expected = plan.actors.filter(actor => actor.identityMode === 'reference')
      if (references.actors.length !== expected.length || expected.some(actor =>
        references.actors.filter(ref => ref.actorId === actor.id && ref.attachmentId === actor.referenceAttachmentId).length !== 1)) {
        throw new MarketingError('ACTOR_REFERENCE_MISSING', 'Attach each named character photo to this conversation and bind it to the saved plan before generating')
      }
      const combined = AbortSignal.any([signal, this.stopping.signal])
      combined.throwIfAborted()
      await review(combined)
      combined.throwIfAborted()
      requireCurrent()
      const accountId = await this.provider.preflight(combined, quality)
      combined.throwIfAborted()
      requireCurrent()
      const target = canvasId === undefined ? await this.provider.createCanvas(`trendHarness · ${plan.product}`, combined) : { canvasId }
      const operationId = brandString<MediaOperationId>(`trend-${randomUUID()}`)
      const job: MarketingJob = {
        operationId, canvasId: target.canvasId, referenceFile: references.productFile, accountId, providerIdentity: this.providerIdentity,
        prompt: renderProductionPrompt(plan, this.modelSelection), receipt: { state: 'unknown', generated: false, outputs: [], code: 'SUBMISSION_RESERVED', ...'projectUrl' in target ? { projectUrl: target.projectUrl } : {} },
      }
      await jobs.put(key, job)
      return this.capture(key, job, () => this.provider.submit({
        operationId, canvasId: target.canvasId, prompt: job.prompt,
        quality,
        referenceFiles: [references.productFile, ...references.actors.map(actor => actor.file)],
      }, combined))
    })
  }

  /** Resume an existing operation under its original provider environment and account.
   * @param owner Current conversation.
   * @param planId Previously submitted plan.
   * @param signal Cancellation of this bounded wait only.
   * @returns The latest durable receipt; never creates another operation.
   */
  resume(owner: SessionId, planId: MarketingPlanId, signal: AbortSignal): Promise<MarketingJob> {
    return this.exclusive(recordKey(owner, planId), async () => {
      const job = this.status(owner, planId)
      if (!job) throw new MarketingError('NO_MEDIA_JOB', 'Generate this plan before requesting recovery')
      if (job.providerIdentity !== this.providerIdentity) throw new MarketingError('PROVIDER_CHANGED', 'Restore the original Pavo environment before recovering this operation')
      const combined = AbortSignal.any([signal, this.stopping.signal])
      const account = await this.provider.preflight(combined)
      if (account !== job.accountId) throw new MarketingError('ACCOUNT_CHANGED', 'Sign in to the original Pavo account before recovering this operation')
      return this.capture(recordKey(owner, planId), job, () => this.provider.resume(
        brandString<MediaOperationId>(job.operationId), combined,
      ))
    })
  }

  /** Stop local waits and drain journal updates before the domain owner closes storage.
   * @returns Resolution after every active media operation has settled locally.
   */
  async dispose(): Promise<void> {
    this.stopping.abort(new Error('Marketing plugin stopped; remote operations are not cancelled'))
    await Promise.allSettled(this.pending.values())
  }

  /** Read an immutable plan owned by the current conversation.
   * @param owner Current conversation.
   * @param planId Previously returned plan id.
   * @returns The saved plan, including required character attachments.
   */
  plan(owner: SessionId, planId: MarketingPlanId): MarketingPlan {
    this.stopping.signal.throwIfAborted()
    const plan = this.domain.table('plans').get(recordKey(owner, planId))
    if (!plan) throw new MarketingError('PLAN_NOT_FOUND', 'Prepare this plan in the current conversation first')
    return plan
  }

  private exclusive(key: MarketingRecordKey, run: () => Promise<MarketingJob>): Promise<MarketingJob> {
    this.stopping.signal.throwIfAborted()
    if (this.pending.has(key)) throw new MarketingError('JOB_BUSY', 'This plan already has an active local operation; wait for its result before continuing')
    const work = Promise.resolve().then(run)
    this.pending.set(key, work)
    const remove = () => { this.pending.delete(key) }
    void work.then(remove, remove)
    return work
  }

  private async capture(key: MarketingRecordKey, job: MarketingJob, run: () => Promise<MediaReceipt>): Promise<MarketingJob> {
    let receipt: MediaReceipt
    try { receipt = await run() } catch (error) {
      receipt = { ...job.receipt, state: 'unknown', code: error instanceof MarketingError || error instanceof PavoMediaError ? error.code : 'PROVIDER_OUTCOME_UNKNOWN' }
    }
    const outputs = [...job.receipt.outputs]
    for (const output of receipt.outputs) if (!outputs.some(item => item.url === output.url)) outputs.push(output)
    const next = { ...job, receipt: {
      ...receipt, outputs,
      ...receipt.projectUrl === undefined && job.receipt.projectUrl !== undefined ? { projectUrl: job.receipt.projectUrl } : {},
    } }
    await this.domain.table('jobs').put(key, next)
    return next
  }
}
