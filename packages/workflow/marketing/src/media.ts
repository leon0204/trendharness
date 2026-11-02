/** Provider-neutral operation receipts; submission and recovery are separate operations. */
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ProductionQuality, ModelSelection } from './quality.ts'

/** Provider operation identity persisted before dispatch. */
export type MediaOperationId = Branded<'MarketingMediaOperationId'>
/** Canvas identity supplied by the user or an existing provider receipt. */
export type MediaCanvasId = Branded<'MarketingMediaCanvasId'>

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
}

/** Immutable provider input, recorded before any external submission. */
export interface MediaSubmission {
  operationId: MediaOperationId
  canvasId: MediaCanvasId
  prompt: string
  referenceFiles: readonly string[]
  quality: ProductionQuality
}

/** Product and role-labelled character files materialized from authorized inputs before dispatch. */
export interface MediaReferences {
  productFile: string
  actors: readonly { actorId: 'A' | 'B'; attachmentId: AttachmentId; file: string }[]
}

/** First provider seam; the marketing runtime owns durable receipts and per-plan serialization. */
export interface MediaProvider {
  /** Model selection is an execution-mode capability, not a model-controlled preference. */
  readonly modelSelection: ModelSelection
  /** Create a dedicated canvas without starting paid media generation.
   * @param title Human-readable project title.
   * @param signal Cancellation of the creation request.
   * @returns The actual created canvas and optional project link.
   */
  createCanvas(title: string, signal: AbortSignal): Promise<{ canvasId: MediaCanvasId; projectUrl?: string }>
  /** Validate executable and live account before reserving a paid submission.
   * @param signal Cancellation of preflight.
   * @param quality New submission targets; explicit providers validate models, Agent providers delegate selection. Omit for recovery.
   * @returns The live provider account identifier, never credentials.
   */
  preflight(signal: AbortSignal, quality?: ProductionQuality): Promise<string>
  /** Submit exactly once; an uncertain response must be recovered, never resubmitted.
   * @param input Persisted operation identity and resolved production prompt.
   * @param signal Cancellation of waiting; it does not cancel the remote operation.
   * @returns Provider receipt or a failure whose outcome may be unknown.
   */
  submit(input: MediaSubmission, signal: AbortSignal): Promise<MediaReceipt>
  /** Recover the existing operation without creating another generation.
   * @param operationId Persisted provider operation identifier.
   * @param signal Cancellation of this bounded wait.
   * @returns Latest provider receipt.
   */
  resume(operationId: MediaOperationId, signal: AbortSignal): Promise<MediaReceipt>
}

/** Validate an external canvas identifier before branding it.
 * @param value User-provided identifier.
 * @returns A validated canvas identity.
 */
export function parseCanvasId(value: string): MediaCanvasId {
  return brandString<MediaCanvasId>(z.string().regex(/^canvas_[a-zA-Z0-9]+$/).parse(value))
}

/** Safe diagnostic with no raw command, environment, credentials, or provider response. */
export class MarketingError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MarketingError'
  }
}
