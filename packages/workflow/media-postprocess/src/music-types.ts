/** Browser-safe music library records and captured production choices. */
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Content identity of an imported audio file. */
export type MusicTrackId = Branded<'MusicTrackId'>
/** Retained audio metadata, without host paths or embedded bytes. */
export interface MusicTrack { id: MusicTrackId; name: string; durationSeconds: number }
/** Immutable choice captured in a plan; null means no background music. */
export interface MusicChoice { track: MusicTrack | null; gainDb: number; fadeSeconds: number }
/** Library view and persistent default for one workflow. */
export interface MusicSnapshot { tracks: MusicTrack[]; selection: MusicChoice; maxBytes: number }
/** Operator-owned audio import and mixing limits. */
export interface MusicConfig {
  /** Maximum uploaded bytes per source audio file. */
  maxBytes: number
  /** Maximum retained tracks in this installation. */
  maxTracks: number
  /** Maximum duration of an imported audio file in seconds. */
  maxDurationSeconds: number
  /** Initial level for workflows without a saved choice, from -40 to -6 dB. */
  defaultGainDb: number
  /** Fade duration at each end, capped at half the finished video duration. */
  fadeSeconds: number
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap { 'media-music/failed': { reason: string } }
}
