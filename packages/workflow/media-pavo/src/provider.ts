/** Pavo canvas Agent adapter using bounded, shell-free CLI calls and existing CLI credentials. */
import { z } from 'zod'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { PavoMediaError, parseCanvasId, receiptSchema } from './media.ts'
import type { MediaOperationId, MediaProvider, MediaReceipt, MediaSubmission, MediaContinuation, PavoConfig } from './media.ts'
import { downloadReference } from './reference.ts'
import type { MediaReply } from './review.ts'

const envelopeSchema = z.object({ ok: z.boolean(), data: z.unknown().optional(), error: z.unknown().optional() })
const resultSchema = z.object({
  operation_id: z.string(), state: z.string(), generated: z.boolean().optional(),
  conversation_id: z.string().optional(), request_id: z.string().optional(), project_url: z.url().optional(),
  outputs: z.array(z.object({ url: z.url(), mime_type: z.string(), task_id: z.string().optional() })).optional(),
  events: z.array(z.object({ type: z.string(), code: z.string().optional(), message: z.string().optional(),
    data: z.unknown().optional(),
  })).optional(),
  review: z.unknown().optional(),
  text: z.string().optional(),
})

/** Use a verified project origin while preserving provider-supplied project and canvas identifiers.
 * @param projectUrl Actual CLI project URL; absence stays absent.
 * @param projectWebUrl Configured page origin; absence preserves the CLI URL.
 * @returns The corresponding project link without copying authentication parameters.
 */
export function projectLink(projectUrl: string | undefined, projectWebUrl: string | undefined): string | undefined {
  if (projectUrl === undefined || projectWebUrl === undefined) return projectUrl
  const original = new URL(projectUrl)
  if (!/^\/canvas\/\d+$/.test(original.pathname)) throw new PavoMediaError('PAVO_PROJECT_URL', 'Pavo returned an unsupported project page; inspect the saved project identifiers')
  const target = new URL(original.pathname, projectWebUrl)
  for (const key of ['canvas_uuid', 'project_uuid']) {
    const value = original.searchParams.get(key)
    if (value !== null) target.searchParams.set(key, value)
  }
  return target.href
}

/** Convert one CLI response without treating planning, EOF, or exit zero as generated media.
 * @param value Untrusted parsed CLI envelope.
 * @param exitCode Actual process exit status.
 * @param operationId Expected existing operation identity.
 * @returns A normalized receipt; unsupported or inconsistent responses fail visibly.
 */
export function decodeReceipt(value: unknown, exitCode: number | null, operationId: MediaOperationId): MediaReceipt {
  const envelope = envelopeSchema.parse(value)
  const result = resultSchema.safeParse(envelope.data)
  if (!result.success) throw new PavoMediaError('PAVO_RESPONSE', 'Pavo returned no valid operation receipt; recover the saved operation instead of submitting again')
  const data = result.data
  if (data.operation_id !== operationId) throw new PavoMediaError('PAVO_ID_MISMATCH', 'Pavo returned a different operation; inspect the saved operation before continuing')
  const outputs = (data.outputs ?? []).map(item => ({
    url: item.url, mimeType: item.mime_type, ...item.task_id === undefined ? {} : { taskId: item.task_id },
  }))
  const failure = data.events?.findLast(event => event.type === 'error')
  const detail = z.object({ detail: z.string() }).safeParse(failure?.data)
  const message = detail.success && detail.data.detail === 'Canvas upload requires a first-party permanent HTTPS URL'
    ? '配图地址被 Pavo 拒绝：外部图片必须先上传为 Pavo 永久素材地址，再提交画布 Agent。'
    : failure?.message ?? data.text
  let state: MediaReceipt['state'] = 'unknown'
  if (data.state === 'awaiting_review') state = 'needs_input'
  else if (data.state === 'failed') state = 'failed'
  else if (data.state === 'cancelled') state = 'cancelled'
  else if (data.state === 'running' || data.state === 'submitted' || data.state === 'pending') state = 'running'
  else if (data.state === 'completed' && envelope.ok && exitCode === 0) {
    state = data.generated === true && outputs.length > 0 ? 'generated' : 'planned'
  }
  return {
    state, generated: data.generated === true && outputs.length > 0, outputs,
    ...data.conversation_id === undefined ? {} : { conversationId: data.conversation_id },
    ...data.request_id === undefined ? {} : { requestId: data.request_id },
    ...data.project_url === undefined ? {} : { projectUrl: data.project_url },
    ...data.review === undefined ? {} : { review: data.review },
    ...failure?.code === undefined ? {} : { code: failure.code },
    ...message === undefined ? {} : { message },
    ...state === 'unknown' ? { code: 'PAVO_OUTCOME_UNKNOWN' } : {},
  }
}

/** CLI-backed media provider; callers persist identity before submit and own operation recovery. */
export class PavoMediaProvider implements MediaProvider {
  /** Validation for persisted provider receipts owned by workflow journals. */
  static readonly receiptSchema: typeof receiptSchema = receiptSchema

  readonly modelSelection: MediaProvider['modelSelection'] = 'agent'
  private executable: string | undefined
  private readonly maxReferenceImages: number

  constructor(private readonly subprocess: SubprocessRuntime, private readonly config: PavoConfig, private readonly fs: Pick<FileSystem, 'processPathFromHostPath'>) {
    this.maxReferenceImages = z.number().int().min(1).max(100).parse(config.maxReferenceImages ?? 10)
  }

  /** Stable recovery identity; changing a display origin does not change the remote account. */
  get identity(): string { return JSON.stringify([this.config.environment, this.config.apiUrl, this.config.webUrl]) }

  /** Reviewable destination without credential paths or process settings. */
  get destination(): Pick<PavoConfig, 'environment' | 'apiUrl' | 'webUrl'> {
    return { environment: this.config.environment, apiUrl: this.config.apiUrl, webUrl: this.config.webUrl }
  }

  async createCanvas(title: string, signal: AbortSignal): Promise<{ canvasId: import('./media.ts').MediaCanvasId; projectUrl?: string }> {
    const result = await this.invoke(['project', 'create', '--title', title], signal)
    const parsed = z.object({
      ok: z.literal(true), data: z.object({ canvas_uuid: z.string(), project_url: z.url().optional() }),
    }).safeParse(result.value)
    if (result.exitCode !== 0 || !parsed.success) throw new PavoMediaError('PAVO_PROJECT', 'Pavo project creation was not confirmed; inspect the Pavo project list before retrying')
    const project = parsed.data.data
    const projectUrl = projectLink(project.project_url, this.config.projectWebUrl)
    return { canvasId: parseCanvasId(project.canvas_uuid), ...projectUrl === undefined ? {} : { projectUrl } }
  }

  async preflight(signal: AbortSignal): Promise<string> {
    this.executable = await this.subprocess.resolveExecutable(this.config.executable, undefined, signal)
    const account = await this.invoke(['account', 'show'], signal)
    const parsed = z.object({
      ok: z.literal(true), data: z.object({ user_info: z.object({ id: z.string().min(1) }) }),
    }).safeParse(account.value)
    if (account.exitCode !== 0 || !parsed.success) throw new PavoMediaError('PAVO_LOGIN', 'Pavo login is unavailable for the configured environment; sign in with Pavo CLI before generating')
    return parsed.data.data.user_info.id
  }

  async submit(input: MediaSubmission, signal: AbortSignal): Promise<MediaReceipt> {
    if (input.referenceFiles.length + (input.referenceUrls?.length ?? 0) > this.maxReferenceImages) {
      return { state: 'failed', generated: false, outputs: [], code: 'PAVO_REFERENCE_LIMIT',
        message: `图片数超过当前传输配置 maxReferenceImages=${this.maxReferenceImages}；未上传或提交生成。请调整配置或修改方案，不要静默丢图。` }
    }
    if (input.referenceFiles.length > 1 || input.referenceUrls?.length || input.audioFiles?.length) {
      return this.submitReferences(input, signal)
    }
    const referenceFile = input.referenceFiles[0]
    const result = await this.invoke([
      'agent', 'run', '--canvas', input.canvasId, '--operation-id', input.operationId,
      '--prompt', input.prompt,
      ...referenceFile === undefined ? [] : ['--file', referenceFile],
      '--timeout', `${this.config.waitSeconds}s`,
    ], signal)
    return this.receipt(result.value, result.exitCode, input.operationId)
  }

  private async submitReferences(input: MediaSubmission, signal: AbortSignal): Promise<MediaReceipt> {
    const attachments = []
    const urls = z.array(z.url().refine((value) => {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password
    })).max(this.maxReferenceImages).parse(input.referenceUrls ?? [])
    const directory = await mkdtemp(join(tmpdir(), 'trend-pavo-input-'))
    try {
      try {
        const files = [...input.referenceFiles]
        for (const [index, url] of urls.entries()) {
          const localPath = await downloadReference(url, directory, index, this.config.referenceDownload, signal)
          const processPath = this.fs.processPathFromHostPath(localPath)
          if (!processPath) throw new PavoMediaError('MEDIA_FILESYSTEM', 'Pavo CLI must share the host attachment filesystem')
          files.push(processPath)
        }
        const sources = [...files.map(file => ({ file, type: 'image' as const })),
          ...(input.audioFiles ?? []).map(file => ({ file, type: 'audio' as const }))]
        for (const { file, type } of sources) {
          const uploaded = await this.invoke(['file', 'upload', '--path', file, '--purpose', 'chat_attachment'], signal)
          const parsed = z.object({ ok: z.literal(true), data: z.object({
            public_url: z.url().refine((value) => { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.hash }),
            content_type: z.string().startsWith(`${type}/`),
            moderation_status: type === 'audio' ? z.enum(['passed', 'not_required']) : z.literal('passed'),
          }) }).safeParse(uploaded.value)
          if (uploaded.exitCode !== 0 || !parsed.success) throw new PavoMediaError(type === 'audio' ? 'PAVO_AUDIO_UPLOAD' : 'PAVO_IMAGE_UPLOAD', `A reference ${type} upload or inspection was not confirmed; no Agent generation was submitted`)
          attachments.push({ type, value: parsed.data.data.public_url, filename: basename(file) })
        }
      } catch (error) {
        if (!(error instanceof PavoMediaError)) throw error
        return { state: 'failed', generated: false, outputs: [], code: error.code, message: error.message }
      }
      const file = join(directory, 'input.json')
      await writeFile(file, JSON.stringify({ prompt: [{ type: 'text', value: input.prompt },
        ...attachments] }), { mode: 0o600, flag: 'wx' })
      const processPath = this.fs.processPathFromHostPath(file)
      if (!processPath) throw new PavoMediaError('MEDIA_FILESYSTEM', 'Pavo CLI must share the host attachment filesystem')
      const result = await this.invoke(['agent', 'run', '--canvas', input.canvasId, '--operation-id', input.operationId,
        '--input-json', processPath, '--timeout', `${this.config.waitSeconds}s`], signal)
      return this.receipt(result.value, result.exitCode, input.operationId)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }

  async resume(operationId: MediaOperationId, signal: AbortSignal): Promise<MediaReceipt> {
    const result = await this.invoke(['agent', 'resume', '--operation-id', operationId, '--timeout', `${this.config.waitSeconds}s`], signal)
    return this.receipt(result.value, result.exitCode, operationId)
  }

  /** Send one follow-up using existing conversation references, without a new canvas or reupload.
   * @param input Journaled operation and explicit continuation instruction.
   * @param signal Cancellation of this bounded wait.
   * @returns Receipt bound to the new operation in the original conversation.
   */
  async continue(input: MediaContinuation, signal: AbortSignal): Promise<MediaReceipt> {
    const result = await this.invoke(['agent', 'run', '--conversation', input.conversationId,
      '--operation-id', input.operationId, '--prompt', input.prompt, '--timeout', `${this.config.waitSeconds}s`], signal)
    const receipt = this.receipt(result.value, result.exitCode, input.operationId)
    if (receipt.conversationId !== input.conversationId) throw new PavoMediaError('PAVO_CONVERSATION_MISMATCH', 'Pavo 返回的会话不匹配，请检查原任务；不要再次提交。')
    return receipt
  }

  /** Forward explicit choices without uploading references or creating another conversation.
   * @param input Reply resolved from the current review and persisted by the caller.
   * @param signal Cancellation of this local wait.
   * @returns Receipt for the CLI-derived reply operation.
   */
  async reply(input: MediaReply, signal: AbortSignal): Promise<MediaReceipt> {
    const directory = await mkdtemp(join(tmpdir(), 'trend-pavo-reply-'))
    try {
      const file = join(directory, 'answers.json')
      await writeFile(file, JSON.stringify({ review_id: input.reviewId, action: 'approve',
        data: { answers: Object.fromEntries(input.answers.map(answer => [answer.questionKey, answer.optionId])) },
      }), { mode: 0o600, flag: 'wx' })
      const processPath = this.fs.processPathFromHostPath(file)
      if (!processPath) throw new PavoMediaError('MEDIA_FILESYSTEM', 'Pavo CLI must share the host attachment filesystem')
      const result = await this.invoke(['agent', 'reply', '--conversation', input.conversationId,
        '--answers-file', processPath, '--timeout', `${this.config.waitSeconds}s`], signal)
      return this.receipt(result.value, result.exitCode, input.operationId)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }

  private receipt(value: unknown, exitCode: number | null, operationId: MediaOperationId): MediaReceipt {
    const result = decodeReceipt(value, exitCode, operationId)
    const projectUrl = projectLink(result.projectUrl, this.config.projectWebUrl)
    return { ...result, ...projectUrl === undefined ? {} : { projectUrl } }
  }

  private async invoke(args: string[], signal: AbortSignal): Promise<{ value: unknown; exitCode: number | null }> {
    using limit = deadline(signal, this.config.timeoutMs, 'PAVO_WAIT_TIMEOUT')
    const executable = this.executable ?? await this.subprocess.resolveExecutable(this.config.executable, undefined, limit.signal)
    const child = this.subprocess.spawn({
      argv: [executable, ...args, '--env', this.config.environment, '--api-url', this.config.apiUrl, '--web-url', this.config.webUrl],
      cwd: this.config.cwd, graceMs: this.config.graceMs, signal: limit.signal,
      ...this.config.home === undefined ? {} : { env: { PAVO_HOME: this.config.home } },
      stdio: { stdin: 'ignore', stdout: { maxBytes: this.config.maxOutputBytes }, stderr: { maxBytes: this.config.maxOutputBytes } },
    })
    try {
      const outcome = await child.done
      limit.signal.throwIfAborted()
      const output = child.collected.stdout?.readFrom(0)
      if (!output || output.lossy) throw new PavoMediaError('PAVO_OUTPUT_LIMIT', 'Pavo output is missing or exceeds the configured limit; recover the saved operation')
      let value: unknown
      try { value = JSON.parse(output.text) } catch (error) {
        throw new PavoMediaError('PAVO_JSON', 'Pavo returned invalid JSON; recover the saved operation', { cause: error })
      }
      return { value, exitCode: outcome.exitCode }
    } finally {
      child.terminate()
      await child.waitForExit()
    }
  }
}
