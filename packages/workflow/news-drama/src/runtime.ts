/** Conversation-owned scripts and durable one-submission media operations. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { PavoMediaProvider, PavoMediaError } from '@deepseek-ai/dsh-media-pavo'
import type { MediaOperationId, MediaCanvasId, MediaProvider, MediaReceipt } from '@deepseek-ai/dsh-media-pavo'
import { DramaError, planIdSchema, planSchema, productionPrompt, resolvePlan } from './plan.ts'
import type { DramaBrief, DramaPlan, DramaPlanId, DramaSeries } from './plan.ts'

type RecordKey = Branded<'DramaRecordKey'>
const jobSchema = z.object({
  operationId: z.string().transform(value => brandString<MediaOperationId>(value)),
  canvasId: z.string().transform(value => brandString<MediaCanvasId>(value)),
  accountId: z.string(), providerIdentity: z.string(), prompt: z.string(), receipt: PavoMediaProvider.receiptSchema,
}).strict()
/** Journaled media receipt, including reservations with an unknown outcome. */
export type DramaJob = z.infer<typeof jobSchema>
/** Independent storage namespace; marketing plans and jobs are never reinterpreted. */
export const dramaDomain = defineDomain({
  name: 'news_drama', version: 1,
  tables: {
    plans: domainTable<RecordKey, DramaPlan>(planSchema),
    selected: domainTable<SessionId, DramaPlanId>(planIdSchema),
    jobs: domainTable<RecordKey, DramaJob>(jobSchema),
  },
})

function key(owner: SessionId, plan: DramaPlanId): RecordKey { return brandString<RecordKey>(JSON.stringify([owner, plan])) }

/** Persists scripts and dispatch reservations; disposal drains local operations before storage closes. */
export class DramaRuntime {
  private readonly stopping = new AbortController()
  private readonly pending = new Map<RecordKey, Promise<unknown>>()
  constructor(
    private readonly domain: Domain<typeof dramaDomain>, private readonly provider: MediaProvider,
    private readonly identity: string, private readonly series: DramaSeries,
  ) {}

  /** Save a validated script and select it for the next generation.
   * @param owner Current conversation.
   * @param brief Validated creative input.
   * @returns The complete script after both writes succeed.
   */
  async prepare(owner: SessionId, brief: DramaBrief): Promise<DramaPlan> {
    this.stopping.signal.throwIfAborted()
    const plan = resolvePlan(brief, this.series)
    return this.exclusive(key(owner, plan.id), async () => {
      await this.domain.table('plans').put(key(owner, plan.id), plan)
      await this.domain.table('selected').put(owner, plan.id)
      return plan
    })
  }

  /** Read only a script owned by this conversation.
   * @param owner Current conversation.
   * @param id Returned script identifier.
   * @returns Stored script; absence rejects without contacting the provider.
   */
  plan(owner: SessionId, id: DramaPlanId): DramaPlan {
    this.stopping.signal.throwIfAborted()
    const plan = this.domain.table('plans').get(key(owner, id))
    if (!plan) throw new DramaError('PLAN_NOT_FOUND', '请先在当前会话保存短剧方案。')
    return plan
  }

  /** Read the last durable receipt without querying the provider.
   * @param owner Current conversation.
   * @param id Saved script identifier.
   * @returns Existing job, or undefined before dispatch reservation.
   */
  status(owner: SessionId, id: DramaPlanId): DramaJob | undefined {
    this.plan(owner, id)
    return this.domain.table('jobs').get(key(owner, id))
  }

  /** Review before provider calls, then reserve and submit exactly once.
   * @param owner Current conversation.
   * @param id Latest saved script; an existing job is returned without another submission.
   * @param signal Cancels local waiting, never claims remote cancellation.
   * @param review Caller-owned configured review, whose rejection prevents external calls.
   * @returns Durable provider receipt; uncertain submission remains recoverable.
   */
  generate(owner: SessionId, id: DramaPlanId, signal: AbortSignal, review: (signal: AbortSignal) => Promise<void>): Promise<DramaJob> {
    return this.exclusive(key(owner, id), async () => {
      const plan = this.plan(owner, id)
      const existing = this.status(owner, id)
      if (existing) return existing
      if (plan.series.requireReferenceImages && plan.series.cast.some(actor => actor.referenceFile === undefined)) {
        throw new DramaError('CHARACTER_REFERENCES_REQUIRED', `请先绑定${plan.series.cast.map(actor => actor.name).join('、')}的原图；剧本可预览，不会临时替换人物生成。`)
      }
      const current = () => {
        if (this.domain.table('selected').get(owner) !== id) throw new DramaError('STALE_PLAN', '方案已更新，请预览并生成最新方案；尚未提交视频生成。')
      }
      current()
      const combined = AbortSignal.any([signal, this.stopping.signal])
      combined.throwIfAborted()
      await review(combined)
      combined.throwIfAborted()
      current()
      const accountId = await this.provider.preflight(combined)
      combined.throwIfAborted()
      current()
      const canvas = await this.provider.createCanvas(`短剧 · ${plan.title}`, combined)
      combined.throwIfAborted()
      current()
      const job: DramaJob = {
        operationId: brandString<MediaOperationId>(`drama-${randomUUID()}`), canvasId: canvas.canvasId,
        accountId, providerIdentity: this.identity, prompt: productionPrompt(plan),
        receipt: { state: 'unknown', generated: false, outputs: [], code: 'SUBMISSION_RESERVED',
          ...canvas.projectUrl === undefined ? {} : { projectUrl: canvas.projectUrl } },
      }
      await this.domain.table('jobs').put(key(owner, id), job)
      return this.capture(key(owner, id), job, () => this.provider.submit({
        operationId: job.operationId, canvasId: job.canvasId, prompt: job.prompt,
        referenceFiles: plan.series.cast.flatMap(actor => actor.referenceFile === undefined ? [] : [actor.referenceFile]),
      }, combined))
    })
  }

  /** Recover the existing operation under its original provider and account.
   * @param owner Current conversation.
   * @param id Previously submitted script identifier.
   * @param signal Cancels the bounded local wait.
   * @returns Updated receipt, without any generation submission.
   */
  resume(owner: SessionId, id: DramaPlanId, signal: AbortSignal): Promise<DramaJob> {
    return this.exclusive(key(owner, id), async () => {
      const job = this.status(owner, id)
      if (!job) throw new DramaError('NO_MEDIA_JOB', '此方案尚未提交生成，无法恢复。')
      if (job.providerIdentity !== this.identity) throw new DramaError('PROVIDER_CHANGED', '请恢复原 Pavo 环境后查询此任务。')
      const combined = AbortSignal.any([signal, this.stopping.signal])
      combined.throwIfAborted()
      const account = await this.provider.preflight(combined)
      if (account !== job.accountId) throw new DramaError('ACCOUNT_CHANGED', '请登录原 Pavo 账号后恢复任务。')
      return this.capture(key(owner, id), job, () => this.provider.resume(job.operationId, combined))
    })
  }

  /** Cancel and drain all local waits while the journal remains open.
   * @returns Resolution after every pending operation has settled and persisted its outcome.
   */
  async dispose(): Promise<void> {
    this.stopping.abort(new Error('Short-drama plugin stopped; remote operations remain recoverable'))
    await Promise.allSettled(this.pending.values())
  }

  private exclusive<T>(id: RecordKey, run: () => Promise<T>): Promise<T> {
    this.stopping.signal.throwIfAborted()
    if (this.pending.has(id)) throw new DramaError('JOB_BUSY', '此方案正在处理，请等待当前操作结束。')
    const work = Promise.resolve().then(run)
    this.pending.set(id, work)
    const remove = () => { this.pending.delete(id) }
    void work.then(remove, remove)
    return work
  }

  private async capture(id: RecordKey, job: DramaJob, run: () => Promise<MediaReceipt>): Promise<DramaJob> {
    let receipt: MediaReceipt
    try { receipt = await run() } catch (error) {
      receipt = { ...job.receipt, state: 'unknown', code: error instanceof PavoMediaError ? error.code : 'MEDIA_OUTCOME_UNKNOWN',
        message: '未确认远端结果；保留原任务，请恢复查询，勿重复生成。' }
    }
    const outputs = [...job.receipt.outputs]
    for (const item of receipt.outputs) if (!outputs.some(existing => existing.url === item.url)) outputs.push(item)
    const next = { ...job, receipt: { ...receipt, outputs,
      ...receipt.projectUrl === undefined && job.receipt.projectUrl !== undefined ? { projectUrl: job.receipt.projectUrl } : {} } }
    await this.domain.table('jobs').put(id, next)
    return next
  }
}
