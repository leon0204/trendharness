/** Conversation-owned plans and durable one-submission media operations. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MusicTrackId } from '@deepseek-ai/dsh-media-postprocess'
import { PavoMediaProvider, PavoMediaError, mediaReplySchema, resolveMediaReply } from '@deepseek-ai/dsh-media-pavo'
import type { MediaAnswers, MediaReviewId, MediaConversationId, PavoMediaService } from '@deepseek-ai/dsh-media-pavo'
import type { MediaOperationId, MediaCanvasId, MediaProvider, MediaReceipt } from '@deepseek-ai/dsh-media-pavo'
import { NewsVideoError, planIdSchema, planSchema, productionPrompt, resolvePlan, imageSchema } from './plan.ts'
import type { NewsVideoBrief, NewsVideoPlan, NewsVideoPlanId, NewsVideoSettings, NewsImage } from './plan.ts'
import { readPresenter } from './director.ts'
import { qualitySchema, type NewsVideoQuality } from './quality.ts'
import type { CompletionConfig } from './completion.ts'

type RecordKey = Branded<'NewsVideoRecordKey'>
const jobSchema = z.object({
  operationId: z.string().transform(value => brandString<MediaOperationId>(value)),
  canvasId: z.string().transform(value => brandString<MediaCanvasId>(value)),
  accountId: z.string(), providerIdentity: z.string(), prompt: z.string(), receipt: PavoMediaProvider.receiptSchema,
  quality: z.array(qualitySchema).optional(),
  reply: mediaReplySchema.optional(),
  continuation: z.object({ previousOperationId: z.string().transform(value => brandString<MediaOperationId>(value)),
    prompt: z.string().min(1) }).strict().optional(),
}).strict()
/** Journaled media receipt, including reservations with an unknown outcome. */
export type NewsVideoJob = z.infer<typeof jobSchema>
/** Independent storage namespace; marketing plans and jobs are never reinterpreted. */
export const newsVideoDomain = defineDomain({
  name: 'news_video', version: 1,
  tables: {
    plans: domainTable<RecordKey, NewsVideoPlan>(planSchema),
    images: domainTable<RecordKey, NewsImage>(imageSchema),
    selected: domainTable<SessionId, NewsVideoPlanId>(planIdSchema),
    jobs: domainTable<RecordKey, NewsVideoJob>(jobSchema),
    attempts: domainTable<RecordKey, NewsVideoJob>(jobSchema),
  },
})

function key(owner: SessionId, plan: NewsVideoPlanId): RecordKey { return brandString<RecordKey>(JSON.stringify([owner, plan])) }

/** Whether rejection happened before generation, with no partial output to recover.
 * @param job Saved provider operation, or undefined before submission.
 * @returns True only for terminal parameter or reference-preparation failures.
 */
export function canRetry(job: NewsVideoJob | undefined): boolean {
  return job !== undefined && job.receipt.state === 'failed' && !job.receipt.generated && !job.receipt.outputs.length
    && job.receipt.requestId === undefined
    && ['000101', 'PAVO_REFERENCE_LIMIT', 'PAVO_IMAGE_SOURCE', 'PAVO_IMAGE_DOWNLOAD', 'PAVO_IMAGE_SIZE',
      'PAVO_IMAGE_EMPTY', 'PAVO_IMAGE_UPLOAD', 'PAVO_AUDIO_UPLOAD'].includes(job.receipt.code ?? '')
}

/** Persists plans and dispatch reservations; disposal drains local operations before storage closes. */
export class NewsVideoRuntime {
  private readonly stopping = new AbortController()
  private readonly pending = new Map<RecordKey, Promise<unknown>>()
  constructor(
    private readonly domain: Domain<typeof newsVideoDomain>, private readonly provider: MediaProvider & Pick<PavoMediaService, 'reply' | 'continue'>,
    private readonly identity: string, private readonly settings: NewsVideoSettings,
    private readonly musicFile: (id: MusicTrackId, signal: AbortSignal) => Promise<string>,
  ) {}

  /** Retain retrieved image identities for subsequent planning in the same conversation.
   * @param owner Current conversation.
   * @param images Candidates from fetched pages and retained news articles.
   * @returns Resolution after all candidates are durable.
   */
  async rememberImages(owner: SessionId, images: readonly NewsImage[]): Promise<void> {
    await this.exclusive(brandString<RecordKey>(JSON.stringify([owner, 'images'])), async () => {
      for (const image of images) await this.domain.table('images').put(brandString<RecordKey>(JSON.stringify([owner, image.id])), image)
    })
  }

  /** Save a validated plan and select it for the next generation.
   * @param owner Current conversation.
   * @param brief Validated creative input.
   * @returns The complete plan after both writes succeed.
   */
  async prepare(owner: SessionId, brief: NewsVideoBrief): Promise<NewsVideoPlan> {
    this.stopping.signal.throwIfAborted()
    const imageIds = new Set([...brief.segments.map(part => part.imageId), ...(brief.reportImages ?? []).map(part => part.imageId),
      ...(brief.excludedImages ?? []).map(part => part.imageId)])
    const images = [...this.domain.table('images').entries()].flatMap(([recordKey, image]) =>
      recordKey === brandString<RecordKey>(JSON.stringify([owner, image.id]))
        && (imageIds.has(image.id) || this.settings.director && brief.sources.some(source => source.url === image.sourceUrl))
        ? [image] : [])
    const presenter = this.settings.director ? await readPresenter(this.settings.director.presenterReferenceFile) : undefined
    const plan = resolvePlan(brief, this.settings, images, presenter)
    return this.exclusive(key(owner, plan.id), async () => {
      await this.domain.table('plans').put(key(owner, plan.id), plan)
      await this.domain.table('selected').put(owner, plan.id)
      return plan
    })
  }

  /** Read only a plan owned by this conversation.
   * @param owner Current conversation.
   * @param id Returned plan identifier.
   * @returns Stored plan; absence rejects without contacting the provider.
   */
  plan(owner: SessionId, id: NewsVideoPlanId): NewsVideoPlan {
    this.stopping.signal.throwIfAborted()
    const plan = this.domain.table('plans').get(key(owner, id))
    if (!plan) throw new NewsVideoError('PLAN_NOT_FOUND', '请先在当前会话保存新闻视频方案。')
    return plan
  }

  /** Read the last durable receipt without querying the provider.
   * @param owner Current conversation.
   * @param id Saved plan identifier.
   * @returns Existing job, or undefined before dispatch reservation.
   */
  status(owner: SessionId, id: NewsVideoPlanId): NewsVideoJob | undefined {
    this.plan(owner, id)
    return this.domain.table('jobs').get(key(owner, id))
  }

  /** Review before provider calls, then reserve and submit exactly once.
   * @param owner Current conversation.
   * @param id Latest saved plan; an existing job is returned without another submission.
   * @param signal Cancels local waiting, never claims remote cancellation.
   * @param review Caller-owned configured review, whose rejection prevents external calls.
   * @param failedOperation Explicit rejected operation to replace after review; omission never resubmits an existing job.
   * @returns Durable provider receipt; uncertain submission remains recoverable.
   */
  generate(owner: SessionId, id: NewsVideoPlanId, signal: AbortSignal,
    review: (signal: AbortSignal) => Promise<void>, failedOperation?: MediaOperationId): Promise<NewsVideoJob> {
    return this.exclusive(key(owner, id), async () => {
      const plan = this.plan(owner, id)
      const existing = this.status(owner, id)
      if (failedOperation !== undefined) {
        if (!existing || existing.operationId !== failedOperation || !canRetry(existing)) {
          throw new NewsVideoError('RETRY_NOT_ALLOWED', '仅可重试明确在生成前被拒绝的原任务；请查询最新状态，结果未知时使用恢复查询。')
        }
        if (existing.providerIdentity !== this.identity) throw new NewsVideoError('PROVIDER_CHANGED', '请恢复原 Pavo 环境后重试此任务。')
      } else if (existing) return existing
      const current = () => {
        if (this.domain.table('selected').get(owner) !== id) throw new NewsVideoError('STALE_PLAN', '方案已更新，请预览并生成最新方案；尚未提交视频生成。')
      }
      current()
      const combined = AbortSignal.any([signal, this.stopping.signal])
      combined.throwIfAborted()
      await review(combined)
      combined.throwIfAborted()
      current()
      const director = plan.version === 2 ? plan.director : undefined
      if (director) {
        const actual = await readPresenter(director.presenter.file)
        if (actual.sha256 !== director.presenter.sha256) {
          throw new NewsVideoError('PRESENTER_CHANGED', '主播照片在规划后被替换，请重新保存方案；尚未提交生成。')
        }
      }
      const audioFiles = plan.backgroundMusic?.track
        ? [await this.musicFile(plan.backgroundMusic.track.id, combined)] : []
      const accountId = await this.provider.preflight(combined)
      if (existing && existing.accountId !== accountId) throw new NewsVideoError('ACCOUNT_CHANGED', '请登录原 Pavo 账号后重试此任务。')
      combined.throwIfAborted()
      current()
      const canvas = existing ? { canvasId: existing.canvasId, projectUrl: existing.receipt.projectUrl }
        : await this.provider.createCanvas(`新闻视频 · ${plan.title}`, combined)
      combined.throwIfAborted()
      current()
      const job: NewsVideoJob = {
        operationId: brandString<MediaOperationId>(`newsVideo-${randomUUID()}`), canvasId: canvas.canvasId,
        accountId, providerIdentity: this.identity, prompt: productionPrompt(plan),
        receipt: { state: 'unknown', generated: false, outputs: [], code: 'SUBMISSION_RESERVED',
          ...canvas.projectUrl === undefined ? {} : { projectUrl: canvas.projectUrl } },
      }
      if (existing) await this.domain.table('attempts').put(brandString<RecordKey>(JSON.stringify([owner, existing.operationId])), existing)
      await this.domain.table('jobs').put(key(owner, id), job)
      return this.capture(key(owner, id), job, () => this.provider.submit({
        operationId: job.operationId, canvasId: job.canvasId, prompt: job.prompt,
        referenceFiles: director ? [director.presenter.file] : [], referenceUrls: plan.images.map(image => image.url), audioFiles,
      }, combined))
    })
  }

  /** Recover the existing operation under its original provider and account.
   * @param owner Current conversation.
   * @param id Previously submitted plan identifier.
   * @param signal Cancels the bounded local wait.
   * @returns Updated receipt, without any generation submission.
   */
  resume(owner: SessionId, id: NewsVideoPlanId, signal: AbortSignal): Promise<NewsVideoJob> {
    return this.exclusive(key(owner, id), async () => {
      const job = this.status(owner, id)
      if (!job) throw new NewsVideoError('NO_MEDIA_JOB', '此方案尚未提交生成，无法恢复。')
      const combined = AbortSignal.any([signal, this.stopping.signal])
      return this.recover(key(owner, id), job, combined)
    })
  }

  /** Forward explicit user choices once, retaining the original project and dispatch history.
   * @param owner Conversation owning the saved plan and review.
   * @param id Saved plan identifier.
   * @param reviewId Outer review event answered by the user.
   * @param answers Actual user-selected option IDs, never inferred approval defaults.
   * @param signal Cancels local waiting; a reserved reply remains recoverable.
   * @returns Saved reply receipt; repeating the same answer does not dispatch again.
   */
  reply(owner: SessionId, id: NewsVideoPlanId, reviewId: MediaReviewId, answers: MediaAnswers,
    signal: AbortSignal): Promise<NewsVideoJob> {
    return this.exclusive(key(owner, id), async () => {
      const existing = this.status(owner, id)
      if (!existing) throw new NewsVideoError('NO_MEDIA_JOB', '此方案尚未提交生成，没有待回答的问题。')
      if (existing.reply?.reviewId === reviewId) {
        if (answers.length !== existing.reply.answers.length || new Set(answers.map(answer => answer.questionKey)).size !== answers.length
          || answers.some(answer => !existing.reply?.answers.some(saved =>
            saved.questionKey === answer.questionKey && saved.optionId === answer.optionId))) {
          throw new NewsVideoError('REPLY_ALREADY_SUBMITTED', '这张确认卡的答案已经提交，不能替换；请恢复查询原任务。')
        }
        return existing
      }
      const reply = resolveMediaReply(existing.receipt, reviewId, answers)
      const combined = AbortSignal.any([signal, this.stopping.signal])
      await this.checkAccount(existing, combined)
      combined.throwIfAborted()
      const job: NewsVideoJob = { ...existing, operationId: reply.operationId, reply,
        receipt: { state: 'unknown', generated: false, outputs: existing.receipt.outputs,
          conversationId: reply.conversationId, code: 'REPLY_RESERVED',
          ...existing.receipt.projectUrl === undefined ? {} : { projectUrl: existing.receipt.projectUrl } } }
      await this.domain.table('attempts').put(brandString<RecordKey>(JSON.stringify([owner, existing.operationId])), existing)
      await this.domain.table('jobs').put(key(owner, id), job)
      return this.capture(key(owner, id), job, () => this.provider.reply(reply, combined))
    })
  }

  /** Continue an ended, unfulfilled turn once after an explicit user request.
   * @param owner Conversation owning the saved plan.
   * @param id Saved plan whose provider turn ended without media.
   * @param previousOperationId Exact terminal operation to continue; stale IDs never start another turn.
   * @param prompt User-authorized continuation instruction; unchanged plan and media remain in Pavo.
   * @param signal Cancellation of local waiting, not the external turn.
   * @returns Durable follow-up receipt; repeats return the reserved operation.
   */
  continue(owner: SessionId, id: NewsVideoPlanId, previousOperationId: MediaOperationId, prompt: string,
    signal: AbortSignal): Promise<NewsVideoJob> {
    return this.exclusive(key(owner, id), async () => {
      const existing = this.status(owner, id)
      if (existing?.continuation?.previousOperationId === previousOperationId) {
        if (existing.continuation.prompt !== prompt) throw new NewsVideoError('CONTINUATION_ALREADY_SUBMITTED', '续接已提交，请恢复查询；不能更换已提交的指令。')
        return existing
      }
      if (!existing || existing.operationId !== previousOperationId || existing.receipt.state !== 'planned'
        || existing.receipt.generated || !existing.receipt.conversationId) {
        throw new NewsVideoError('CONTINUATION_NOT_ALLOWED', '仅可续接已结束但未产出媒体的原操作；运行中、待确认或结果未知时不能发新一轮。')
      }
      const combined = AbortSignal.any([signal, this.stopping.signal])
      await this.checkAccount(existing, combined)
      combined.throwIfAborted()
      const operationId = brandString<MediaOperationId>(`newsFollowup-${randomUUID()}`)
      const conversationId = brandString<MediaConversationId>(existing.receipt.conversationId)
      const job: NewsVideoJob = { ...existing, operationId, continuation: { previousOperationId, prompt },
        receipt: { state: 'unknown', generated: false, outputs: existing.receipt.outputs, conversationId,
          code: 'CONTINUATION_RESERVED', ...existing.receipt.projectUrl === undefined ? {} : { projectUrl: existing.receipt.projectUrl } } }
      await this.domain.table('attempts').put(brandString<RecordKey>(JSON.stringify([owner, existing.operationId])), existing)
      await this.domain.table('jobs').put(key(owner, id), job)
      return this.capture(key(owner, id), job, () => this.provider.continue({ operationId, conversationId, prompt }, combined))
    })
  }

  /** Wait for the same operation and inspect its outputs; never repeats a paid submission.
   * @param owner Conversation owning the operation.
   * @param id Saved plan identifier.
   * @param signal Cancels local work; receipts and completed inspections remain durable.
   * @param config Remote wait, sampling and candidate limits.
   * @param inspect Evidence-producing inspection of one returned video URL.
   * @returns Latest job, including partial checks; a nonterminal receipt means the wait budget expired.
   */
  complete(owner: SessionId, id: NewsVideoPlanId, signal: AbortSignal, config: CompletionConfig,
    inspect: (url: string, signal: AbortSignal) => Promise<NewsVideoQuality>): Promise<NewsVideoJob> {
    return this.exclusive(key(owner, id), async () => {
      let job = this.status(owner, id)
      if (!job) throw new NewsVideoError('NO_MEDIA_JOB', '此方案尚未提交生成。')
      const combined = AbortSignal.any([signal, this.stopping.signal])
      const deadline = AbortSignal.timeout(config.waitTimeoutMs)
      const waiting = AbortSignal.any([combined, deadline])
      while (job.receipt.state === 'running' || job.receipt.state === 'unknown') {
        combined.throwIfAborted()
        try {
          await delay(config.pollIntervalMs, undefined, { signal: waiting })
          job = await this.recover(key(owner, id), job, waiting)
        } catch (error) {
          combined.throwIfAborted()
          if (deadline.aborted) return job
          throw error
        }
        if (deadline.aborted) return job
      }
      combined.throwIfAborted()
      if (job.receipt.state !== 'generated' || !job.receipt.generated) return job
      const videos = job.receipt.outputs.filter(item => item.mimeType.startsWith('video/')).slice(0, config.maxVideos)
      for (const video of videos) {
        if (job.quality?.some(review => review.videoUrl === video.url && review.status !== 'incomplete')) continue
        const review = await inspect(video.url, combined)
        combined.throwIfAborted()
        job = { ...job, quality: [...(job.quality ?? []).filter(item => item.videoUrl !== video.url), review] }
        await this.domain.table('jobs').put(key(owner, id), job)
      }
      return job
    })
  }

  private async recover(id: RecordKey, job: NewsVideoJob, signal: AbortSignal): Promise<NewsVideoJob> {
    await this.checkAccount(job, signal)
    return this.capture(id, job, () => this.provider.resume(job.operationId, signal))
  }

  private async checkAccount(job: NewsVideoJob, signal: AbortSignal): Promise<void> {
    if (job.providerIdentity !== this.identity) throw new NewsVideoError('PROVIDER_CHANGED', '请恢复原 Pavo 环境后查询此任务。')
    signal.throwIfAborted()
    const account = await this.provider.preflight(signal)
    if (account !== job.accountId) throw new NewsVideoError('ACCOUNT_CHANGED', '请登录原 Pavo 账号后恢复任务。')
  }

  /** Cancel and drain all local waits while the journal remains open.
   * @returns Resolution after every pending operation has settled and persisted its outcome.
   */
  async dispose(): Promise<void> {
    this.stopping.abort(new Error('News-video plugin stopped; remote operations remain recoverable'))
    await Promise.allSettled(this.pending.values())
  }

  private exclusive<T>(id: RecordKey, run: () => Promise<T>): Promise<T> {
    this.stopping.signal.throwIfAborted()
    if (this.pending.has(id)) throw new NewsVideoError('JOB_BUSY', '此方案正在处理，请等待当前操作结束。')
    const work = Promise.resolve().then(run)
    this.pending.set(id, work)
    const remove = () => { this.pending.delete(id) }
    void work.then(remove, remove)
    return work
  }

  private async capture(id: RecordKey, job: NewsVideoJob, run: () => Promise<MediaReceipt>): Promise<NewsVideoJob> {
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
