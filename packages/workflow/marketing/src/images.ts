/** Uploaded-image membership survives model-context compaction and stays scoped to one Session. */
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

const imageSchema = z.object({
  attachmentId: z.string().min(1).transform(AttachmentId), mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  width: z.number().int().positive(), height: z.number().int().positive(), bytes: z.number().int().positive(),
  name: z.string().optional(),
  originalDimensions: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
}).strict().transform((ref): ImageAttachmentRef => ({
  attachmentId: ref.attachmentId, mediaType: ref.mediaType, width: ref.width, height: ref.height, bytes: ref.bytes,
  ...ref.name === undefined ? {} : { name: ref.name },
  ...ref.originalDimensions === undefined ? {} : { originalDimensions: ref.originalDimensions },
}))

const images: ProjectionDefinition<'marketing/images', ImageAttachmentRef[]> = {
  key: 'marketing/images', stateVersion: 1, stateSchema: z.array(imageSchema), init: () => [],
  apply(state, event) {
    if (event.type !== 'user/message') return state
    let result = state
    for (const block of event.data.content) {
      if (block.type !== 'image' || result.some(ref => ref.attachmentId === block.attachment.attachmentId)) continue
      result = [...result, block.attachment]
    }
    return result
  },
}

/** Conversation-owned uploaded images; no raw history or projection handles cross this API. */
export interface MarketingImages {
  /** @param session Conversation whose historical uploads are authorized.
   * @returns Immutable stored-image references, including uploads removed from the active model context.
   */
  inSession(session: Session): readonly ImageAttachmentRef[]
}

/** Recover attachment membership before exposing marketing tools; the plugin fiber owns registration.
 * @param ctx Scope with the required sessionProjections service.
 * @returns An image-membership reader containing no file bytes or cross-session lookups.
 */
export async function prepareMarketingImages(ctx: Context): Promise<MarketingImages> {
  const handle = await ctx.sessionProjections.register(images)
  return { inSession: session => handle.stateOf(session) }
}
