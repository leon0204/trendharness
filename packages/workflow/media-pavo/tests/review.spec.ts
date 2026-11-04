/** Choice validation and the Pavo CLI review identity used for interrupted-answer recovery. */
import { expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MediaReceipt } from '../src/media.ts'
import { mediaReview, resolveMediaReply, type MediaReviewId } from '../src/review.ts'

const eventId = brandString<MediaReviewId>('event-42')
const receipt: MediaReceipt = { state: 'needs_input', generated: false, outputs: [], conversationId: '333',
  review: { event_id: eventId, data: { review_type: 'canvas_feedback', details: {
    review_id: 'wrong-business-id', questions: [{ key: 'q1', kind: 'single_choice', label: '继续方式', required: true,
      options: [{ value: 'segment_and_compose', label: '分段生成＋合成' }] }],
    authority: { sensitiveInternalState: 'not for model context' },
  } } } }

it('projects only question fields and uses the CLI operation identity, not the nested business ID', () => {
  const projected = mediaReview(receipt)
  expect(projected).toMatchObject({ supported: true, eventId, questions: [{ key: 'q1' }] })
  expect(JSON.stringify(projected)).not.toMatch(/authority|wrong-business-id/)
  const reply = resolveMediaReply(receipt, eventId, [{ questionKey: 'q1', optionId: 'segment_and_compose' }])
  expect(reply).toMatchObject({ conversationId: '333', reviewId: eventId,
    operationId: 'review-5801ffded67cf57af59779fa875cd159' })
})

it.each([
  [], [{ questionKey: 'q1', optionId: '分段生成＋合成' }], [{ questionKey: 'unknown', optionId: 'segment_and_compose' }],
  [{ questionKey: 'q1', optionId: 'segment_and_compose' }, { questionKey: 'q1', optionId: 'segment_and_compose' }],
].map(answers => ({ answers })))('rejects missing, invented, labelled or repeated choices without selecting a default: $answers', ({ answers }) => {
  expect(() => resolveMediaReply(receipt, eventId, answers)).toThrow(/选项编号/)
})

it('rejects stale events, settled operations and unsupported review types', () => {
  const answers = [{ questionKey: 'q1', optionId: 'segment_and_compose' }]
  expect(() => resolveMediaReply(receipt, brandString<MediaReviewId>('wrong-business-id'), answers)).toThrow(/确认卡已更新/)
  expect(() => resolveMediaReply({ ...receipt, state: 'generated' }, eventId, answers)).toThrow(/没有待回答/)
  expect(mediaReview({ ...receipt, review: { type: 'unknown' } }).supported).toBe(false)
  expect(() => resolveMediaReply({ ...receipt, review: null }, eventId, answers)).toThrow(/此类确认卡/)
})
