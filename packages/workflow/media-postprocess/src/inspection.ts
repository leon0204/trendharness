/** Measured video evidence; sampled images do not establish speech accuracy or full visual coverage. */
export interface VideoInspectionRequest {
  /** Number of evenly spaced frame samples, including opening and ending. */
  frameCount: number
  /** Maximum frame width; smaller originals are never enlarged. */
  frameMaxWidth: number
}

/** Retained evidence from one complete decode and deterministic frame sampling. */
export interface VideoInspection {
  videoFile: string
  manifestFile: string
  sha256: string
  width: number
  height: number
  durationSeconds: number
  hasAudio: boolean
  decoded: true
  frames: { seconds: number; file: string }[]
}
