/** Historical upload membership remains available after compaction and checkpoint recovery. */
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished } from 'vitest'
import { prepareMarketingImages } from '../src/images.ts'

it('recovers compacted uploads, isolates conversations and restores valid or stale checkpoints', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const session = ctx.sessions.create(SessionId('marketing-uploads'))
  const other = ctx.sessions.create(SessionId('unrelated-uploads'))
  const first = { attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/jpeg' as const, width: 10, height: 20, bytes: 100 }
  const initial = session.append('user/message', createUserMessage({ content: [{ type: 'image', attachment: first }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const images = await prepareMarketingImages(ctx)
  expect(images.inSession(session)).toEqual([first])
  const checkpoint = ctx.sessionProjections.checkpoint(session)
  const summary = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Earlier context summarized' }], source: { kind: 'user' } }), {
    surfaceOp: { op: 'replace', startSeq: initial.seq, endSeq: initial.seq }, sourceEventSeqs: [initial.seq],
  })
  expect(session.deriveMessages().flatMap(message => message.content).some(block => block.type === 'image')).toBe(false)
  expect(images.inSession(session)).toEqual([first])
  expect(images.inSession(other)).toEqual([])
  const compactedCheckpoint = ctx.sessionProjections.checkpoint(session)
  const second = { ...first, attachmentId: AttachmentId(`sha256:${'b'.repeat(64)}`) }
  const uploaded = session.append('user/message', createUserMessage({ content: [{ type: 'image', attachment: second }, { type: 'image', attachment: first }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const expected = [first, second]
  expect(images.inSession(session)).toEqual(expected)
  const full = [initial, summary, uploaded]
  const restore = (rows: typeof checkpoint, events: typeof full, from: number) => ctx.sessionProjections.restore(rows, events, SessionLogOffset(from), session.header, session.inheritedEventCount).checkpoint['marketing/images']?.val
  expect(restore(checkpoint, [initial, summary, uploaded], 0)).toEqual(expected)
  expect(restore(compactedCheckpoint, [summary, uploaded], 1)).toEqual(expected)
  expect(restore({}, full, 0)).toEqual(expected)
  expect(restore({ 'marketing/images': { ver: 999, seq: initial.seq, val: [] } }, full, 0)).toEqual(expected)
})
