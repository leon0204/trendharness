/** Explicit answers to Pavo choice cards, with the CLI's durable review operation identity. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { PavoMediaError, type MediaOperationId, type MediaReceipt } from './media.ts'

/** Outer HumanReview event identity, not details.review_id. */
export type MediaReviewId = Branded<'PavoMediaReviewId'>
/** Conversation receiving the answer. */
export type MediaConversationId = Branded<'PavoMediaConversationId'>

const cardSchema = z.object({
  event_id: z.string().min(1),
  data: z.object({
    review_type: z.literal('canvas_feedback'),
    details: z.object({ questions: z.array(z.object({
      key: z.string().min(1), kind: z.literal('single_choice'),
      label: z.string().min(1), required: z.boolean(),
      options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).min(1),
    })).min(1) }),
  }),
})

/** Explicit option IDs supplied from the user's answer; labels are not accepted as IDs. */
export const mediaAnswersSchema = z.array(z.object({
  questionKey: z.string().min(1), optionId: z.string().min(1),
}).strict()).min(1)
/** Answers whose authorization remains owned by the workflow caller. */
export type MediaAnswers = z.infer<typeof mediaAnswersSchema>

/** Persist before dispatch so an interrupted reply is recovered instead of resubmitted. */
export const mediaReplySchema = z.object({
  operationId: z.string().min(1).transform(value => brandString<MediaOperationId>(value)),
  conversationId: z.string().min(1).transform(value => brandString<MediaConversationId>(value)),
  reviewId: z.string().min(1).transform(value => brandString<MediaReviewId>(value)),
  answers: mediaAnswersSchema,
}).strict()
/** Resolved CLI reply; it never starts a new canvas or Agent conversation. */
export type MediaReply = z.infer<typeof mediaReplySchema>

/** Questions safe to present, or a card that must be handled in Pavo. */
export type MediaReview = { supported: true; eventId: MediaReviewId; questions: z.infer<typeof cardSchema>['data']['details']['questions'] }
  | { supported: false; message: string }

/** Project only actionable choice fields; retain unsupported cards in the journal.
 * @param receipt Current persisted receipt.
 * @returns Choice questions, or an explicit unsupported-card result without approval defaults.
 */
export function mediaReview(receipt: MediaReceipt): MediaReview {
  const card = cardSchema.safeParse(receipt.review)
  if (!card.success || !receipt.conversationId) return { supported: false as const,
    message: '此确认卡暂不支持在 Harness 内回答，请打开原 Pavo 项目处理，再恢复查询。' }
  return { supported: true as const, eventId: brandString<MediaReviewId>(card.data.event_id),
    questions: card.data.data.details.questions }
}

/** Resolve explicit choices against the current card before any provider call.
 * @param receipt Latest needs_input receipt.
 * @param reviewId Outer event ID presented to the user.
 * @param answers User-selected question and option IDs.
 * @returns Validated reply with the operation ID used by Pavo CLI's agent reply.
 */
export function resolveMediaReply(receipt: MediaReceipt, reviewId: MediaReviewId, answers: MediaAnswers): MediaReply {
  if (receipt.state !== 'needs_input') throw new PavoMediaError('PAVO_REVIEW_NOT_PENDING', '当前没有待回答的 Pavo 确认卡，请查询任务状态。')
  const review = mediaReview(receipt)
  if (!review.supported || !receipt.conversationId) throw new PavoMediaError('PAVO_REVIEW_UNSUPPORTED', '请在原 Pavo 项目处理此类确认卡；尚未提交答案。')
  if (review.eventId !== reviewId) throw new PavoMediaError('PAVO_REVIEW_STALE', '确认卡已更新，请读取当前问题；尚未提交旧答案。')
  const choices = new Map(answers.map(answer => [answer.questionKey, answer.optionId]))
  if (choices.size !== answers.length || choices.size === 0
    || answers.some(answer => !review.questions.some(question => question.key === answer.questionKey
      && question.options.some(option => option.value === answer.optionId)))
    || review.questions.some(question => question.required && !choices.has(question.key))) {
    throw new PavoMediaError('PAVO_REVIEW_ANSWERS', '请按当前问题提交完整、无重复的选项编号；尚未提交答案。')
  }
  // Pavo CLI derives review-<sha256(JSON({conversation,review}))[:32]> before dispatch.
  // Go encoding/json escapes these characters; match its journal identity for uncertain replies.
  const document = JSON.stringify({ conversation: receipt.conversationId, review: reviewId })
    .replace(/[<>&\u2028\u2029]/g, value => `\\u${value.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const operationId = brandString<MediaOperationId>(`review-${createHash('sha256').update(document).digest('hex').slice(0, 32)}`)
  return { operationId, conversationId: brandString<MediaConversationId>(receipt.conversationId), reviewId,
    answers: [...answers].sort((a, b) => a.questionKey.localeCompare(b.questionKey)) }
}
