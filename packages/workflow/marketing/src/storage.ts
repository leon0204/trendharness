/** Authoritative marketing drafts and dispatch receipts, scoped to the owning conversation. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { planIdSchema, planSchema } from './plan.ts'
import { receiptSchema } from './media.ts'

/** Composite conversation/plan key; never returned as a cross-conversation lookup token. */
export type MarketingRecordKey = Branded<'MarketingRecordKey'>

/** A persisted dispatch reservation survives an unknown provider outcome. */
export const jobSchema = z.object({
  operationId: z.string(), canvasId: z.string(), providerIdentity: z.string(), accountId: z.string(),
  prompt: z.string(), referenceFile: z.string().optional(), receipt: receiptSchema,
}).strict()

/** Durable job data; provider credentials are never stored here. */
export type MarketingJob = z.infer<typeof jobSchema>

/** Initial marketing-domain format; plan and job records are independent immutable/replaceable values. */
export const marketingDomain = defineDomain({
  name: 'marketing', version: 1,
  tables: {
    plans: domainTable<MarketingRecordKey, z.infer<typeof planSchema>>(planSchema),
    jobs: domainTable<MarketingRecordKey, MarketingJob>(jobSchema),
    selected_plans: domainTable<SessionId, z.infer<typeof planSchema>['id']>(planIdSchema),
  },
})
