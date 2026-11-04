/** Provider-neutral operation receipts; submission and recovery are separate operations. */
import { z } from 'zod'
import { PavoMediaProvider } from '@deepseek-ai/dsh-media-pavo'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ProductionQuality, ModelSelection } from './quality.ts'

/** Provider operation identity persisted before dispatch. */
export type MediaOperationId = import('@deepseek-ai/dsh-media-pavo').MediaOperationId
/** Canvas identity supplied by the user or an existing provider receipt. */
export type MediaCanvasId = import('@deepseek-ai/dsh-media-pavo').MediaCanvasId

/** Persisted media receipt, retaining review payloads and successful partial outputs. */
export const receiptSchema = PavoMediaProvider.receiptSchema

/** A provider receipt does not imply final assembly or quality review. */
export type MediaReceipt = import('@deepseek-ai/dsh-media-pavo').MediaReceipt

/** Shared CLI settings retained in the marketing configuration. */
export type PavoConfig = import('@deepseek-ai/dsh-media-pavo').PavoConfig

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
