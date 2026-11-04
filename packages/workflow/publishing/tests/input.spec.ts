/** Validation must fail before a browser or upload can be started. */
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { validateCopy } from '../src/input.ts'

const fields = { title: '空芯光纤新进展', caption: '根据报道整理的科技资讯。', tags: ['科技资讯'] }
it('rejects missing fields, missing files, false MP4s and oversized captions', async () => {
  const signal = new AbortController().signal
  await expect(validateCopy({}, signal)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(validateCopy({ ...fields, video: '/missing/video.mp4' }, signal)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(validateCopy({ ...fields, video: '/missing/video.mp4', caption: '文'.repeat(999) }, signal)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const root = await mkdtemp(join(tmpdir(), 'publishing-input-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const video = join(root, 'video.mp4')
  await writeFile(video, 'This is not an MP4 file')
  await expect(validateCopy({ ...fields, video }, signal)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await writeFile(video, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom00000000')]))
  const first = await validateCopy({ ...fields, video }, signal)
  await writeFile(video, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom00000001')]))
  const second = await validateCopy({ ...fields, video }, signal)
  expect(first.sha256).not.toBe(second.sha256)
})
