/** Bounded recovery policy for one already-submitted news video operation. */
export interface CompletionConfig {
  /** Total remote recovery budget after the initial submit; never resubmits generation. */
  waitTimeoutMs: number
  /** Delay between provider recovery requests. */
  pollIntervalMs: number
  /** Maximum returned video candidates inspected per operation. */
  maxVideos: number
  /** Number of evenly spaced video frames read by the configured vision model. */
  frameCount: number
  /** Maximum frame width in pixels, without upscaling. */
  frameMaxWidth: number
  /** Allowed difference from the planned video duration. */
  durationToleranceSeconds: number
}
