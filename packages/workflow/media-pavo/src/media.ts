/** Provider-neutral operation receipts; submission and recovery are separate operations. */
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { MediaReply, MediaConversationId } from './review.ts'

/** Provider operation identity persisted before dispatch. */
export type MediaOperationId = Branded<'PavoMediaOperationId'>
/** Canvas identity supplied by the user or an existing provider receipt. */
export type MediaCanvasId = Branded<'PavoMediaCanvasId'>

/** Persisted media receipt, retaining review payloads and successful partial outputs. */
export const receiptSchema = z.object({
  state: z.enum(['unknown', 'running', 'needs_input', 'generated', 'planned', 'failed', 'cancelled']),
  generated: z.boolean(),
  outputs: z.array(z.object({ url: z.url(), mimeType: z.string(), taskId: z.string().optional() }).strict()),
  conversationId: z.string().optional(), requestId: z.string().optional(),
  projectUrl: z.url().optional(), review: z.unknown().optional(), code: z.string().optional(), message: z.string().optional(),
}).strict()

/** A generation receipt never implies that editing, subtitles, or quality review are complete. */
export type MediaReceipt = z.infer<typeof receiptSchema>

/** All deployment values needed to recover the same provider operation. */
export interface PavoConfig {
  /** Pavo executable name or absolute process-world path. */
  executable: string
  /** Absolute working directory in the subprocess execution world. */
  cwd: string
  /** Optional isolated CLI credential and operation store; omission uses the CLI default. */
  home?: string
  /** CLI credential environment, never switched automatically. */
  environment: 'test' | 'testcn' | 'dev'
  /** API base URL matching the CLI login. */
  apiUrl: string
  /** Web origin matching the CLI login. */
  webUrl: string
  /** Verified project-page origin; omitted preserves CLI links. Does not change authentication or recovery identity. */
  projectWebUrl?: string
  /** Maximum remote wait per submit or resume command. */
  waitSeconds: number
  /** Local process deadline, greater than the remote wait. */
  timeoutMs: number
  /** Grace period for local subprocess termination. */
  graceMs: number
  /** Maximum captured bytes for each CLI output stream. */
  maxOutputBytes: number
  /** Maximum image attachments transferred per operation; omitted legacy configurations use ten.
   * This is a transfer budget, not a model capability claim.
   */
  maxReferenceImages?: number
  /** Source-image transfer policy; null or omission disables remote image downloads. */
  referenceDownload?: {
    /** Exact HTTPS source hostnames; redirects are not followed. */
    allowedHosts: string[]
    /** Maximum bytes per downloaded image, enforced while reading. */
    maxBytes: number
    /** Total connection and body-read deadline per image in milliseconds. */
    timeoutMs: number
  } | null
}

/** Immutable provider input, recorded before any external submission. */
export interface MediaSubmission {
  operationId: MediaOperationId
  canvasId: MediaCanvasId
  prompt: string
  referenceFiles: readonly string[]
  /** Retrieved HTTPS images, downloaded and inspected through Pavo upload after local files. Omission attaches no remote images. */
  referenceUrls?: readonly string[]
  /** Local audio in the subprocess filesystem, uploaded after images. Omission attaches no audio. */
  audioFiles?: readonly string[]
}

/** Explicit new turn in an existing conversation after its preceding turn ended. */
export interface MediaContinuation {
  operationId: MediaOperationId
  conversationId: MediaConversationId
  prompt: string
}

/** Canvas operations; workflow consumers own consent, durable reservations and recovery. */
export interface PavoMediaService {
  /** Environment and login endpoints used to bind recovery. */
  readonly identity: string
  /** Destination shown before submission, without credential paths. */
  readonly destination: Pick<PavoConfig, 'environment' | 'apiUrl' | 'webUrl'>
  /** Model selection is an execution-mode capability, not a model-controlled preference. */
  readonly modelSelection: 'agent'
  /** Create a dedicated canvas without starting paid media generation.
   * @param title Human-readable project title.
   * @param signal Cancellation of the creation request.
   * @returns The actual created canvas and optional project link.
   */
  createCanvas(title: string, signal: AbortSignal): Promise<{ canvasId: MediaCanvasId; projectUrl?: string }>
  /** Validate executable and live account before reserving a paid submission.
   * @param signal Cancellation of preflight.
   * @returns The live provider account identifier, never credentials.
   */
  preflight(signal: AbortSignal): Promise<string>
  /** Submit exactly once; an uncertain response must be recovered, never resubmitted.
   * @param input Persisted operation identity and resolved production prompt.
   * @param signal Cancellation of waiting; it does not cancel the remote operation.
   * @returns Provider receipt or a failure whose outcome may be unknown.
   */
  submit(input: MediaSubmission, signal: AbortSignal): Promise<MediaReceipt>
  /** Answer the current review once; callers persist the resolved reply before dispatch.
   * @param input Explicit user choices and the CLI-derived reply operation identity.
   * @param signal Cancellation of waiting, not remote execution.
   * @returns Reply receipt; uncertain outcomes must use resume with input.operationId.
   */
  reply(input: MediaReply, signal: AbortSignal): Promise<MediaReceipt>
  /** Start one explicitly requested follow-up in the same conversation after a terminal receipt.
   * @param input Reserved operation and continuation instruction, persisted before dispatch.
   * @param signal Cancellation of waiting, not remote work.
   * @returns New turn receipt; recover an uncertain outcome with its reserved operation ID.
   */
  continue(input: MediaContinuation, signal: AbortSignal): Promise<MediaReceipt>
  /** Recover the existing operation without creating another generation.
   * @param operationId Persisted provider operation identifier.
   * @param signal Cancellation of this bounded wait.
   * @returns Latest provider receipt.
   */
  resume(operationId: MediaOperationId, signal: AbortSignal): Promise<MediaReceipt>
}

/** Operations consumed by workflow journals independently of deployment settings. */
export type MediaProvider = Pick<PavoMediaService, 'modelSelection' | 'createCanvas' | 'preflight' | 'submit' | 'resume'>

/** Validate an external canvas identifier before branding it.
 * @param value User-provided identifier.
 * @returns A validated canvas identity.
 */
export function parseCanvasId(value: string): MediaCanvasId {
  return brandString<MediaCanvasId>(z.string().regex(/^canvas_[a-zA-Z0-9]+$/).parse(value))
}

/** Safe diagnostic with no raw command, environment, credentials, or provider response. */
export class PavoMediaError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PavoMediaError'
  }
}
