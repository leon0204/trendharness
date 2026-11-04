/** Provider receipts preserve review, uncertain and generated states independently. */
import { expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { decodeReceipt } from '../src/provider.ts'
import type { MediaOperationId } from '../src/media.ts'

it('keeps reviews and partial outputs distinct from planning and completed generation', () => {
  const id = brandString<MediaOperationId>('test-operation')
  const decode = (data: object, ok = true, code = 0) => decodeReceipt({ ok, data: { operation_id: id, ...data } }, code, id)
  expect(decode({ state: 'completed', generated: false }).state).toBe('planned')
  expect(decode({ state: 'completed', generated: false, text: 'This turn reached its time limit.' }))
    .toMatchObject({ state: 'planned', message: 'This turn reached its time limit.' })
  expect(decode({ state: 'completed', generated: true }).state).toBe('planned')
  expect(decode({ state: 'completed', generated: true, outputs: [{ url: 'https://example.com/v.mp4', mime_type: 'video/mp4' }] }).state).toBe('generated')
  const review = { event_id: 'opaque-review', questions: [{ options: [{ id: 'opaque-choice' }] }] }
  expect(decode({ state: 'awaiting_review', review })).toMatchObject({ state: 'needs_input', review })
  expect(decode({ state: 'completed', generated: true }, false, 5).state).toBe('unknown')
  expect(decode({ state: 'new-provider-state' }).state).toBe('unknown')
  expect(decode({ state: 'failed', text: 'Earlier planning text', events: [{ type: 'error', code: '009999', message: '服务内部错误' }] }, false, 3))
    .toMatchObject({ state: 'failed', generated: false, outputs: [], code: '009999', message: '服务内部错误' })
  expect(decode({ state: 'failed', events: [{ type: 'error', code: '000101', message: '参数校验失败',
    data: { detail: 'Canvas upload requires a first-party permanent HTTPS URL' } }] }, false, 4).message)
    .toContain('先上传为 Pavo 永久素材地址')
  expect(() => decodeReceipt({ ok: true, data: { operation_id: 'different', state: 'running' } }, 0, id)).toThrow(/different operation/)
  expect(() => decodeReceipt({ ok: false }, 3, id)).toThrow(/valid operation receipt/)
})
