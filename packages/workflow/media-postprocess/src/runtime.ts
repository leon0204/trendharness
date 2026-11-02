/** Local, bounded subtitle rendering; original media is immutable and only verified outputs are published. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { MediaPostprocessError, paginateCues, renderAss, renderSrt, resolveCues } from './subtitles.ts'
import type { SubtitleCue, SubtitleStyle } from './subtitles.ts'

/** Deployment-owned limits and executable paths; no provider account is required. */
export interface MediaPostprocessConfig extends SubtitleStyle {
  /** Absolute host directory holding conversation-owned outputs. */
  outputRoot: string
  /** FFmpeg executable name or absolute path; requires libass and libx264. */
  ffmpeg: string
  /** ffprobe executable name or absolute path for media inspection. */
  ffprobe: string
  /** Exact HTTPS material hostnames accepted for downloads; redirects are rejected. */
  allowedDownloadHosts: string[]
  /** Maximum input size in bytes, applied to local files and streaming downloads. */
  maxVideoBytes: number
  /** Maximum source video duration in seconds. */
  maxDurationSeconds: number
  /** Total download and render deadline in milliseconds. */
  timeoutMs: number
  /** Subprocess termination grace period in milliseconds. */
  graceMs: number
  /** Retained stdout and stderr byte budget per subprocess stream. */
  maxOutputBytes: number
  /** H.264 constant rate factor; lower values retain more detail. */
  crf: number
  /** H.264 encoding speed preset. */
  preset: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast' | 'medium' | 'slow' | 'slower' | 'veryslow'
}

/** Opaque subtitle render identity. */
export type SubtitleJobId = Branded<'SubtitleJobId'>

/** Exactly one source selected by a calling tool; cue timing is supplied, not inferred. */
export interface SubtitleRequest {
  source: { kind: 'url'; url: string } | { kind: 'file'; path: string }
  cues: readonly SubtitleCue[]
  offsetSeconds: number
  sourceReference: string
}

/** Completed files and measured metadata; completion does not assert audio alignment. */
export interface SubtitleResult {
  state: 'completed'
  jobId: SubtitleJobId
  videoFile: string
  subtitleFile: string
  assFile: string
  manifestFile: string
  width: number
  height: number
  durationSeconds: number
  hasAudio: boolean
  audioSyncVerified: false
  timing: 'provided-timeline'
}

const probeSchema = z.object({
  streams: z.array(z.object({
    codec_type: z.string(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
    duration: z.string().optional(), side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
  })),
  format: z.object({ duration: z.string() }),
})

/** Validate downloads before issuing network requests; redirects are deliberately not followed.
 * @param input Source URL already authorized by a user request or provider result.
 * @param allowedHosts Exact deployment-approved CDN hosts.
 * @returns Parsed HTTPS URL without embedded credentials or fragments.
 */
export function validateMediaUrl(input: string, allowedHosts: readonly string[]): URL {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port && url.port !== '443' || !allowedHosts.includes(url.hostname)) {
    throw new MediaPostprocessError('MEDIA_URL', '视频地址不在允许的 HTTPS 素材域名中；请配置素材域名或使用已下载的视频文件。')
  }
  return url
}

/** Shared rendering runtime used by independent media tools and business plugins. */
export class MediaPostprocessRuntime {
  private readonly stopping = new AbortController()
  private readonly pending = new Set<Promise<SubtitleResult>>()

  constructor(
    private readonly fs: FileSystem,
    private readonly subprocess: SubprocessRuntime,
    private readonly config: MediaPostprocessConfig,
  ) {}

  /** Burn supplied captions into a new file; cancellation removes unpublished output and never changes the source.
   * @param owner Conversation owning the output directory.
   * @param cwd Authorized source-file working directory.
   * @param request Explicit video and planned caption timeline.
   * @param signal Cancellation of the entire local operation.
   * @returns Probed MP4, editable SRT/ASS and an execution manifest. No audio-sync claim is made.
   */
  render(owner: SessionId, cwd: string, request: SubtitleRequest, signal: AbortSignal): Promise<SubtitleResult> {
    const work = this.renderOwned(owner, cwd, request, AbortSignal.any([signal, this.stopping.signal]))
    this.pending.add(work)
    const settled = () => { this.pending.delete(work) }
    void work.then(settled, settled)
    return work
  }

  /** Abort and drain subprocesses before withdrawing the service.
   * @returns Resolution after every owned render has removed partial files.
   */
  async dispose(): Promise<void> {
    this.stopping.abort(new MediaPostprocessError('MEDIA_STOPPED', '字幕处理已停止；原视频未修改，可重新执行字幕处理。'))
    await Promise.allSettled(this.pending)
  }

  private async renderOwned(owner: SessionId, cwd: string, request: SubtitleRequest, signal: AbortSignal): Promise<SubtitleResult> {
    using limit = deadline(signal, this.config.timeoutMs, 'SUBTITLE_TIMEOUT')
    limit.signal.throwIfAborted()
    const ownerKey = createHash('sha256').update(owner).digest('hex').slice(0, 24)
    const root = join(this.config.outputRoot, ownerKey)
    if (!this.fs.processPathFromHostPath(root)) throw new MediaPostprocessError('MEDIA_FILESYSTEM', '字幕插件需要与 FFmpeg 共用本地文件系统。')
    await mkdir(root, { recursive: true })
    const directory = await mkdtemp(join(root, '.render-'))
    const jobId = brandString<SubtitleJobId>(`subtitles-${randomUUID()}`)
    const destination = join(root, jobId)
    try {
      const input = join(directory, 'input.mp4')
      await this.materialize(request.source, cwd, input, limit.signal)
      const before = await this.probe(directory, 'input.mp4', limit.signal)
      const cues = resolveCues(request.cues, request.offsetSeconds, before.durationSeconds)
      const pages = paginateCues(cues, this.config)
      await writeFile(join(directory, 'subtitles.ass'), renderAss(pages, before.width, before.height, this.config))
      await writeFile(join(directory, 'subtitles.srt'), renderSrt(pages))
      await this.command(this.config.ffmpeg, [
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-i', 'input.mp4', '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', 'ass=subtitles.ass', '-c:v', 'libx264', '-crf', String(this.config.crf), '-preset', this.config.preset,
        '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', 'subtitled.mp4',
      ], directory, limit.signal)
      const after = await this.probe(directory, 'subtitled.mp4', limit.signal)
      if (after.width !== before.width || after.height !== before.height || after.hasAudio !== before.hasAudio
        || Math.abs(after.durationSeconds - before.durationSeconds) > 0.15) {
        throw new MediaPostprocessError('MEDIA_VERIFICATION', '字幕输出的尺寸、音轨或时长与原视频不符，未交付该文件；原视频已保留。')
      }
      const sourceHash = createHash('sha256').update(await readFile(input)).digest('hex')
      await writeFile(join(directory, 'manifest.json'), JSON.stringify({
        version: 1, jobId, sourceHash, sourceReference: request.sourceReference,
        suppliedCues: request.cues, offsetSeconds: request.offsetSeconds, renderedCues: pages,
        style: { fontName: this.config.fontName, fontSizeRatio: this.config.fontSizeRatio, bottomMarginRatio: this.config.bottomMarginRatio,
          maxCharsPerLine: this.config.maxCharsPerLine, maxLines: this.config.maxLines },
        encoding: { codec: 'libx264', crf: this.config.crf, preset: this.config.preset },
        media: after, timing: 'provided-timeline', audioSyncVerified: false,
      }, null, 2) + '\n')
      await rm(input)
      limit.signal.throwIfAborted()
      await rename(directory, destination)
      const path = (name: string) => {
        const mapped = this.fs.processPathFromHostPath(join(destination, name))
        if (!mapped) throw new MediaPostprocessError('MEDIA_FILESYSTEM', '无法映射字幕输出文件路径。')
        return mapped
      }
      return { state: 'completed', jobId, ...after, timing: 'provided-timeline', audioSyncVerified: false,
        videoFile: path('subtitled.mp4'), subtitleFile: path('subtitles.srt'), assFile: path('subtitles.ass'), manifestFile: path('manifest.json') }
    } finally { await rm(directory, { recursive: true, force: true }) }
  }

  private async materialize(source: SubtitleRequest['source'], cwd: string, destination: string, signal: AbortSignal): Promise<void> {
    if (source.kind === 'file') {
      const target = await this.fs.resolve(source.path, { cwd, signal })
      const data = await this.fs.readBytes(target, signal, this.config.maxVideoBytes)
      await writeFile(destination, data, { signal })
      return
    }
    const url = validateMediaUrl(source.url, this.config.allowedDownloadHosts)
    const response = await fetch(url, { signal, redirect: 'manual' })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new MediaPostprocessError('MEDIA_DOWNLOAD', '视频下载失败或地址发生跳转；请提供可直接下载的成片地址。')
    }
    if (Number(response.headers.get('content-length')) > this.config.maxVideoBytes) {
      await response.body.cancel()
      throw new MediaPostprocessError('MEDIA_SIZE', '视频超过字幕插件的文件大小限制。')
    }
    const file = await open(destination, 'wx')
    try {
      let total = 0
      for await (const chunk of response.body) {
        total += chunk.length
        if (total > this.config.maxVideoBytes) throw new MediaPostprocessError('MEDIA_SIZE', '视频超过字幕插件的文件大小限制。')
        signal.throwIfAborted()
        await file.writeFile(chunk)
      }
    } finally { await file.close() }
  }

  private async probe(directory: string, file: string, signal: AbortSignal) {
    const output = await this.command(this.config.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', file], directory, signal)
    const parsed = probeSchema.parse(JSON.parse(output))
    const video = parsed.streams.find(stream => stream.codec_type === 'video')
    const durationSeconds = Number(video?.duration ?? parsed.format.duration)
    if (!video?.width || !video.height || !Number.isFinite(durationSeconds)
      || durationSeconds <= 0 || durationSeconds > this.config.maxDurationSeconds) {
      throw new MediaPostprocessError('MEDIA_PROBE', '无法读取视频画面或时长超出配置范围；请使用有效的短视频文件。')
    }
    const rotated = (video.side_data_list ?? []).some(item => item.rotation !== undefined && Math.abs(item.rotation) % 180 === 90)
    return { width: rotated ? video.height : video.width, height: rotated ? video.width : video.height,
      durationSeconds, hasAudio: parsed.streams.some(stream => stream.codec_type === 'audio') }
  }

  private async command(executable: string, args: string[], directory: string, signal: AbortSignal): Promise<string> {
    const program = await this.subprocess.resolveExecutable(executable, undefined, signal)
    const processDirectory = this.fs.processPathFromHostPath(directory)
    if (!processDirectory) throw new MediaPostprocessError('MEDIA_FILESYSTEM', 'FFmpeg 无法访问字幕工作目录。')
    const child = this.subprocess.spawn({ argv: [program, ...args], cwd: processDirectory, signal, graceMs: this.config.graceMs,
      stdio: { stdin: 'ignore', stdout: { maxBytes: this.config.maxOutputBytes }, stderr: { maxBytes: this.config.maxOutputBytes } } })
    try {
      const outcome = await child.done
      signal.throwIfAborted()
      if (outcome.exitCode !== 0) throw new MediaPostprocessError('MEDIA_PROCESS', '视频处理失败；请检查 FFmpeg 的 libass/libx264 支持、字体和输入音视频编码，再重试字幕处理。')
      const stdout = child.collected.stdout?.readFrom(0)
      if (!stdout || stdout.lossy) throw new MediaPostprocessError('MEDIA_OUTPUT_LIMIT', '视频处理输出超过配置限制，未确认处理结果。')
      return stdout.text
    } finally { child.terminate(); await child.waitForExit() }
  }
}
