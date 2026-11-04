/** Validation for imported music metadata and persisted defaults. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MusicTrackId } from './music-types.ts'

/** A content hash identifies bytes independently of the display name. */
export const musicIdSchema = z.string().regex(/^music-[a-f0-9]{64}$/).transform(value => brandString<MusicTrackId>(value))
/** Metadata accepted from the durable music library. */
export const musicTrackSchema = z.object({
  id: musicIdSchema, name: z.string().trim().min(1).max(160), durationSeconds: z.number().positive(),
}).strict()
/** Exact music settings frozen when a production plan is prepared. */
export const musicChoiceSchema = z.object({
  track: musicTrackSchema.nullable(), gainDb: z.number().min(-40).max(-6), fadeSeconds: z.number().min(0).max(5),
}).strict()
