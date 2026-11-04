/** Persisted inspection evidence, with explicit limits on what sampled frames can establish. */
import { z } from 'zod'

const frameSchema = z.object({
  seconds: z.number(), file: z.string(),
  observation: z.object({
    subtitles: z.enum(['visible', 'absent', 'unclear']),
    subtitleText: z.string().max(2000),
    newsVisual: z.enum(['visible', 'absent', 'unclear']),
    issues: z.array(z.string().max(1000)).max(20),
  }).optional(),
  model: z.string().optional(), sessionIds: z.array(z.string()).optional(),
  error: z.string().optional(),
}).strict()

/** Durable inspection reports never convert unknown checks into a pass. */
export const qualitySchema = z.object({
  videoUrl: z.url(), status: z.enum(['sampled_pass', 'issues', 'incomplete']),
  issues: z.array(z.string()), limitations: z.array(z.string()),
  evidence: z.object({
    videoFile: z.string(), manifestFile: z.string(), sha256: z.string(),
    width: z.number(), height: z.number(), durationSeconds: z.number(), hasAudio: z.boolean(), decoded: z.literal(true),
    frames: z.array(frameSchema),
  }).optional(),
}).strict()

/** One video's measured and model-observed review; links remain usable when review fails. */
export type NewsVideoQuality = z.infer<typeof qualitySchema>
/** Strict model response for one frame; the model cannot declare the entire video approved. */
export const frameObservationSchema = frameSchema.shape.observation.unwrap()
