/** Caption formatting preserves supplied timing and rejects unrenderable intervals. */
import { expect, it } from 'vitest'
import { resolveCues, paginateCues, renderAss, renderSrt } from '../src/subtitles.ts'
import { validateMediaUrl } from '../src/runtime.ts'

const style = { fontName: 'Noto Sans CJK SC', fontSizeRatio: 0.055, bottomMarginRatio: 0.16, maxCharsPerLine: 16, maxLines: 2 }

it('keeps the saved two-interval narration and intentional pauses', () => {
  const cues = resolveCues([
    { startSeconds: 0, endSeconds: 6, text: '工作日的早晨，一瓶冰镇的苹果黄芪水带来清新活力' },
    { startSeconds: 6, endSeconds: 11, text: '0糖0脂0能量，东方草本清新回甘' },
  ], 0, 11.066)
  const pages = paginateCues(cues, style)
  expect(pages.map(({ startSeconds, endSeconds }) => [startSeconds, endSeconds])).toEqual([[0, 6], [6, 11]])
  expect(renderSrt(pages)).toMatchInlineSnapshot(`
    "1
    00:00:00,000 --> 00:00:06,000
    工作日的早晨，一瓶冰镇的苹果黄芪
    水带来清新活力

    2
    00:00:06,000 --> 00:00:11,000
    0糖0脂0能量，东方草本清新回甘
    "
  `)
  expect(resolveCues([{ startSeconds: 1, endSeconds: 2, text: 'test' }], 0.5, 3)[0]).toMatchObject({ startSeconds: 1.5, endSeconds: 2.5 })
})

it.each([
  { cues: [{ startSeconds: 2, endSeconds: 1, text: '倒序' }] },
  { cues: [{ startSeconds: 0, endSeconds: 12, text: '超时长' }] },
  { cues: [{ startSeconds: 0, endSeconds: 6, text: '一' }, { startSeconds: 5, endSeconds: 8, text: '二' }] },
])('rejects invalid finished-video caption timing', ({ cues }) => {
  expect(() => resolveCues(cues, 0, 11)).toThrow(/字幕时间/)
})

it('pages long text within its interval and neutralizes ASS override injection', () => {
  const cues = paginateCues([{ startSeconds: 2, endSeconds: 6, text: '字'.repeat(64) }], style)
  expect(cues.map(cue => [cue.startSeconds, cue.endSeconds])).toEqual([[2, 4], [4, 6]])
  expect(cues.every(cue => cue.text.split('\n').length <= 2)).toBe(true)
  const ass = renderAss([{ startSeconds: 0, endSeconds: 1, text: '{\\pos(0,0)}报价\\N你好\n第二行' }], 1080, 1920, style)
  expect(ass).toContain('PlayResX: 1080')
  expect(ass).not.toContain('{\\pos')
  expect(ass).toContain('｛＼pos(0,0)｝报价＼N你好\\N第二行')
})

it('only permits exact HTTPS material hosts without credentials or custom ports', () => {
  const allowed = ['media.example.com']
  expect(validateMediaUrl('https://media.example.com/video.mp4?signature=value', allowed).hostname).toBe(allowed[0])
  for (const url of ['http://media.example.com/video', 'https://media.example.com.evil.com/video', 'https://user:password@media.example.com/video', 'https://127.0.0.1/video', 'https://media.example.com:444/video']) {
    expect(() => validateMediaUrl(url, allowed)).toThrow(/HTTPS/)
  }
})
