/** Planned subtitle timelines and resolution-relative ASS/SRT formatting. */
import { z } from 'zod'

/** One supplied caption interval; timing comes from the caller, not speech recognition. */
export const cueSchema = z.object({
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  text: z.string().trim().min(1).max(2000),
}).strict()

/** Caption text with seconds on the finished video's timeline. */
export type SubtitleCue = z.infer<typeof cueSchema>

/** Rendering choices resolved from deployment configuration. */
export interface SubtitleStyle {
  /** Installed font family covering the caption language. */
  fontName: string
  /** Font size as a fraction of the shorter video dimension. */
  fontSizeRatio: number
  /** Bottom caption margin as a fraction of displayed video height. */
  bottomMarginRatio: number
  /** Maximum Unicode code points per visual line. */
  maxCharsPerLine: number
  /** Maximum visual lines per caption page. */
  maxLines: number
}

/** Visible, retryable local failure; no source credentials or subprocess stderr are included. */
export class MediaPostprocessError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MediaPostprocessError'
  }
}

/** Validate ordered captions against actual media duration, preserving gaps.
 * @param cues Supplied plan or user-authored captions.
 * @param offsetSeconds Explicit uniform adjustment, positive delays captions.
 * @param durationSeconds Actual probed video duration.
 * @returns Shifted captions; invalid, overlapping or out-of-range intervals throw.
 */
export function resolveCues(cues: readonly SubtitleCue[], offsetSeconds: number, durationSeconds: number): SubtitleCue[] {
  const resolved = cues.map(cue => ({ ...cue, startSeconds: cue.startSeconds + offsetSeconds, endSeconds: cue.endSeconds + offsetSeconds }))
  let previousEnd = 0
  for (const cue of resolved) {
    if (cue.startSeconds < previousEnd || cue.endSeconds <= cue.startSeconds || cue.endSeconds > durationSeconds) {
      throw new MediaPostprocessError('SUBTITLE_TIMELINE', '字幕时间重叠或超出成片时长；请调整起止时间或整体偏移后重试。')
    }
    previousEnd = cue.endSeconds
  }
  return resolved
}

function time(seconds: number, ass: boolean): string {
  const units = ass ? 100 : 1000
  const ticks = Math.round(seconds * units)
  const total = Math.floor(ticks / units)
  const h = Math.floor(total / 3600)
  const m = Math.floor(total / 60) % 60
  const s = total % 60
  return `${ass ? h : String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${ass ? '.' : ','}${String(ticks % units).padStart(ass ? 2 : 3, '0')}`
}

/** Split long supplied intervals into readable pages with proportional, explicitly estimated timing.
 * @param cues Validated ordered timeline.
 * @param style Configured line and page limits.
 * @returns Caption pages; original text is retained except whitespace normalization and line breaks.
 */
export function paginateCues(cues: readonly SubtitleCue[], style: SubtitleStyle): SubtitleCue[] {
  return cues.flatMap((cue) => {
    const chars = Array.from(cue.text.replace(/\s+/gu, ' ').trim())
    const pageSize = style.maxCharsPerLine * style.maxLines
    const pages: SubtitleCue[] = []
    for (let start = 0; start < chars.length; start += pageSize) {
      const end = Math.min(start + pageSize, chars.length)
      const lines: string[] = []
      for (let line = start; line < end; line += style.maxCharsPerLine) lines.push(chars.slice(line, Math.min(line + style.maxCharsPerLine, end)).join(''))
      pages.push({
        startSeconds: cue.startSeconds + (cue.endSeconds - cue.startSeconds) * start / chars.length,
        endSeconds: cue.startSeconds + (cue.endSeconds - cue.startSeconds) * end / chars.length,
        text: lines.join('\n'),
      })
    }
    return pages
  })
}

/** Format caption pages for portable subtitle editing.
 * @param cues Caption pages with newline-separated visual lines.
 * @returns UTF-8 SRT contents.
 */
export function renderSrt(cues: readonly SubtitleCue[]): string {
  return cues.map((cue, index) => `${index + 1}\n${time(cue.startSeconds, false)} --> ${time(cue.endSeconds, false)}\n${cue.text}\n`).join('\n')
}

/** Format libass subtitles without permitting caller text to inject ASS overrides.
 * @param cues Validated caption pages.
 * @param width Actual displayed video width.
 * @param height Actual displayed video height.
 * @param style Explicit font and safe-area settings.
 * @returns ASS document with a white, black-outlined caption style.
 */
export function renderAss(cues: readonly SubtitleCue[], width: number, height: number, style: SubtitleStyle): string {
  const fontSize = Math.round(Math.min(width, height) * style.fontSizeRatio)
  const margin = Math.round(height * style.bottomMarginRatio)
  const side = Math.round(width * 0.06)
  const outline = Math.max(1, Math.round(fontSize * 0.055))
  const escape = (text: string) => text.replaceAll('\\', '＼').replaceAll('{', '｛').replaceAll('}', '｝').replaceAll('\r', '').replaceAll('\n', '\\N')
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes',
    '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${style.fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},0,2,${side},${side},${margin},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map(cue => `Dialogue: 0,${time(cue.startSeconds, true)},${time(cue.endSeconds, true)},Default,,0,0,0,,${escape(cue.text)}`), '',
  ].join('\n')
}
