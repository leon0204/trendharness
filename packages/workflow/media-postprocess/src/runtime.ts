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
import type { MusicChoice, MusicConfig, MusicTrack, MusicTrackId } from './music-types.ts'
import { musicChoiceSchema, musicIdSchema } from './music-schema.ts'
import type { SubtitleCue, SubtitleStyle } from './subtitles.ts'
import type { VideoInspection, VideoInspectionRequest } from './inspection.ts'

/** Deployment-owned limits and executable paths; no provider account is required. */
export interface MediaPostprocessConfig extends SubtitleStyle {
  /** Absolute host directory holding conversation-owned outputs. */
  outputRoot: string
  /** Optional durable music library and import limits. */
  music?: MusicConfig | null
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

/** Verified music mix; voice timing and video packets are preserved rather than regenerated. */
export interface MusicMixResult {
  state: 'completed'
  videoFile: string
  manifestFile: string
  width: number
  height: number
  durationSeconds: number
  hasAudio: boolean
  music: MusicChoice
  originalAudioRetained: boolean
  videoReencoded: false
}

const probeSchema = z.object({
  streams: z.array(z.object({
    codec_type: z.string(), disposition: z.object({ attached_pic: z.number().optional() }).optional(),
    width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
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
  private readonly pending = new Set<Promise<unknown>>()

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
    return this.track(() => this.renderOwned(owner, cwd, request, AbortSignal.any([signal, this.stopping.signal])))
  }

  /** Decode an immutable copy and retain sampled frames for a separate visual review.
   * @param owner Conversation owning the evidence.
   * @param cwd Authorized source-file directory.
   * @param source Exact returned video or authorized local file.
   * @param request Explicit frame sampling budget.
   * @param signal Cancels download, decoding and sampling.
   * @returns Measured metadata, content hash and frame paths; no semantic or audio-sync verdict.
   */
  inspect(owner: SessionId, cwd: string, source: SubtitleRequest['source'], request: VideoInspectionRequest, signal: AbortSignal): Promise<VideoInspection> {
    return this.track(async () => {
      using limit = deadline(AbortSignal.any([signal, this.stopping.signal]), this.config.timeoutMs, 'MEDIA_INSPECTION_TIMEOUT')
      limit.signal.throwIfAborted()
      const root = join(this.config.outputRoot, createHash('sha256').update(owner).digest('hex').slice(0, 24))
      await mkdir(root, { recursive: true })
      const directory = await mkdtemp(join(root, '.inspect-'))
      const destination = join(root, `inspection-${randomUUID()}`)
      const path = (name: string) => {
        const mapped = this.fs.processPathFromHostPath(join(destination, name))
        if (!mapped) throw new MediaPostprocessError('MEDIA_FILESYSTEM', '无法读取成片检查文件。')
        return mapped
      }
      try {
        await this.materialize(source, cwd, join(directory, 'video.mp4'), limit.signal)
        const media = await this.probe(directory, 'video.mp4', limit.signal)
        await this.command(this.config.ffmpeg, ['-v', 'error', '-xerror', '-nostdin', '-protocol_whitelist', 'file,pipe',
          '-i', 'video.mp4', '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'], directory, limit.signal)
        const frames = []
        for (let i = 0; i < request.frameCount; i++) {
          const seconds = media.durationSeconds * (i + 0.5) / request.frameCount
          const name = `frame-${i}.jpg`
          await this.command(this.config.ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
            '-ss', String(seconds), '-i', 'video.mp4', '-frames:v', '1', '-vf', `scale=min(${request.frameMaxWidth}\\,iw):-2`,
            '-q:v', '2', name], directory, limit.signal)
          frames.push({ seconds, file: path(name) })
        }
        const result: VideoInspection = { ...media, decoded: true, frames,
          sha256: createHash('sha256').update(await readFile(join(directory, 'video.mp4'))).digest('hex'),
          videoFile: path('video.mp4'), manifestFile: path('manifest.json') }
        await writeFile(join(directory, 'manifest.json'), JSON.stringify(result, null, 2) + '\n', { signal: limit.signal })
        limit.signal.throwIfAborted()
        await rename(directory, destination)
        return result
      } finally { await rm(directory, { recursive: true, force: true }) }
    })
  }

  private track<T>(run: () => Promise<T>): Promise<T> {
    const work = Promise.resolve().then(run)
    this.pending.add(work)
    const settled = () => { this.pending.delete(work) }
    void work.then(settled, settled)
    return work
  }

  /** Normalize and retain uploaded audio without trusting its filename or extension.
   * @param name Display label only.
   * @param bytes Uploaded audio bytes.
   * @param limits Music library limits.
   * @param signal Import cancellation.
   * @returns Content identity and measured duration after successful decoding.
   */
  importMusic(name: string, bytes: Uint8Array, limits: MusicConfig, signal: AbortSignal): Promise<MusicTrack> {
    return this.track(async () => {
      using limit = deadline(AbortSignal.any([signal, this.stopping.signal]), this.config.timeoutMs, 'MUSIC_TIMEOUT')
      limit.signal.throwIfAborted()
      if (!bytes.length || bytes.length > limits.maxBytes) throw new MediaPostprocessError('MUSIC_SIZE', '音乐文件大小超出限制。')
      const id = musicIdSchema.parse(`music-${createHash('sha256').update(bytes).digest('hex')}`)
      const root = join(this.config.outputRoot, 'music-library')
      await mkdir(root, { recursive: true })
      const directory = await mkdtemp(join(root, '.import-'))
      try {
        await writeFile(join(directory, 'input'), bytes, { signal: limit.signal })
        const raw = await this.command(this.config.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', 'input'], directory, limit.signal)
        const parsed = probeSchema.parse(JSON.parse(raw))
        const duration = Number(parsed.format.duration)
        if (!parsed.streams.some(stream => stream.codec_type === 'audio') || parsed.streams.some(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1)
          || !Number.isFinite(duration) || duration <= 0 || duration > limits.maxDurationSeconds) {
          throw new MediaPostprocessError('MUSIC_FORMAT', '请上传有效的纯音频文件，时长不能超过音乐库限制。')
        }
        await this.command(this.config.ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', 'input', '-vn',
          '-af', 'loudnorm=I=-16:TP=-2:LRA=11', '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '128k', 'track.m4a'], directory, limit.signal)
        limit.signal.throwIfAborted()
        await rename(join(directory, 'track.m4a'), join(root, `${id}.m4a`))
        return { id, name, durationSeconds: duration }
      } finally { await rm(directory, { recursive: true, force: true }) }
    })
  }

  /** Read an imported audio preview; IDs cannot address other files.
   * @param id Validated library track identity.
   * @param maxBytes Maximum retained preview bytes.
   * @param signal Read cancellation.
   * @returns Browser-playable normalized audio data URL.
   */
  musicPreview(id: MusicTrackId, maxBytes: number, signal: AbortSignal): Promise<string> {
    return this.track(async () => {
      signal.throwIfAborted()
      const bytes = await readFile(this.musicPath(id), { signal: AbortSignal.any([signal, this.stopping.signal]) })
      if (bytes.length > maxBytes) throw new MediaPostprocessError('MUSIC_SIZE', '试听文件超过大小限制。')
      return `data:audio/mp4;base64,${bytes.toString('base64')}`
    })
  }

  /** Resolve a retained music file for an external provider upload, without exposing arbitrary paths.
   * @param id Frozen library identity from a saved plan.
   * @param signal Cancellation before dispatch.
   * @returns Provider-compatible MP3 path in the subprocess filesystem; missing files reject before generation.
   */
  musicFile(id: MusicTrackId, signal: AbortSignal): Promise<string> {
    return this.track(async () => {
      using limit = deadline(AbortSignal.any([signal, this.stopping.signal]), this.config.timeoutMs, 'MUSIC_TIMEOUT')
      limit.signal.throwIfAborted()
      let bytes: Buffer
      try { bytes = await readFile(this.musicPath(id), { signal: limit.signal }) } catch (error) {
        limit.signal.throwIfAborted()
        throw new MediaPostprocessError('MUSIC_NOT_FOUND', '计划中的音乐文件不可用，请重新导入并保存计划。', { cause: error })
      }
      const root = join(this.config.outputRoot, 'music-library')
      const directory = await mkdtemp(join(root, '.export-'))
      try {
        await writeFile(join(directory, 'input.m4a'), bytes, { signal: limit.signal })
        await this.command(this.config.ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
          '-i', 'input.m4a', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', 'music.mp3'], directory, limit.signal)
        limit.signal.throwIfAborted()
        const target = join(root, `${musicIdSchema.parse(id)}.mp3`)
        const processPath = this.fs.processPathFromHostPath(target)
        if (!processPath) throw new MediaPostprocessError('MEDIA_FILESYSTEM', '音乐库与生成工具需要共用附件文件系统。')
        await rename(join(directory, 'music.mp3'), target)
        return processPath
      } finally { await rm(directory, { recursive: true, force: true }) }
    })
  }

  /** Add selected music while copying video packets and retaining the original narration.
   * @param owner Conversation owning the result.
   * @param cwd Authorized working directory for a local video input.
   * @param source Video without existing music; embedded music cannot be separated here.
   * @param choice Frozen library selection and mixing levels.
   * @param signal Cancellation covering download, mixing and verification.
   * @returns New MP4 and manifest; the original video remains unchanged.
   */
  mixMusic(owner: SessionId, cwd: string, source: SubtitleRequest['source'], choice: MusicChoice, signal: AbortSignal): Promise<MusicMixResult> {
    return this.track(async () => {
      const selected = musicChoiceSchema.parse(choice)
      if (!selected.track) throw new MediaPostprocessError('MUSIC_NOT_SELECTED', '尚未选择背景音乐。')
      using limit = deadline(AbortSignal.any([signal, this.stopping.signal]), this.config.timeoutMs, 'MUSIC_TIMEOUT')
      limit.signal.throwIfAborted()
      const root = join(this.config.outputRoot, createHash('sha256').update(owner).digest('hex').slice(0, 24))
      await mkdir(root, { recursive: true })
      const directory = await mkdtemp(join(root, '.music-'))
      const destination = join(root, `music-${randomUUID()}`)
      try {
        await this.materialize(source, cwd, join(directory, 'input.mp4'), limit.signal)
        const before = await this.probe(directory, 'input.mp4', limit.signal)
        await writeFile(join(directory, 'music.m4a'), await readFile(this.musicPath(selected.track.id), { signal: limit.signal }))
        const fade = Math.min(selected.fadeSeconds, before.durationSeconds / 2)
        const bed = `[1:a]atrim=duration=${before.durationSeconds},asetpts=PTS-STARTPTS,volume=${selected.gainDb}dB,afade=t=in:d=${fade},afade=t=out:st=${before.durationSeconds - fade}:d=${fade}[bed]`
        const mix = before.hasAudio
          ? ';[0:a:0]asplit=2[voice][key];[bed][key]sidechaincompress=threshold=0.02:ratio=4:attack=20:release=250[ducked];[voice][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=true[out]'
          : ';[bed]anull[out]'
        await this.command(this.config.ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', 'input.mp4', '-stream_loop', '-1', '-i', 'music.m4a',
          '-filter_complex', bed + mix, '-map', '0:v:0', '-map', '[out]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
          '-t', String(before.durationSeconds), '-movflags', '+faststart', 'with-music.mp4'], directory, limit.signal)
        const after = await this.probe(directory, 'with-music.mp4', limit.signal)
        if (!after.hasAudio || after.width !== before.width || after.height !== before.height
          || Math.abs(after.durationSeconds - before.durationSeconds) > 0.15) {
          throw new MediaPostprocessError('MEDIA_VERIFICATION', '配乐输出的时长或尺寸不符，未交付该文件；原视频已保留。')
        }
        const metadata = { state: 'completed' as const, ...after, music: selected, originalAudioRetained: before.hasAudio, videoReencoded: false as const }
        await writeFile(join(directory, 'manifest.json'), JSON.stringify(metadata, null, 2) + '\n')
        await rm(join(directory, 'input.mp4')); await rm(join(directory, 'music.m4a'))
        limit.signal.throwIfAborted()
        await rename(directory, destination)
        const videoFile = this.fs.processPathFromHostPath(join(destination, 'with-music.mp4'))
        const manifestFile = this.fs.processPathFromHostPath(join(destination, 'manifest.json'))
        if (!videoFile || !manifestFile) throw new MediaPostprocessError('MEDIA_FILESYSTEM', '无法访问配乐成片路径。')
        return { ...metadata, videoFile, manifestFile }
      } finally { await rm(directory, { recursive: true, force: true }) }
    })
  }

  private musicPath(id: MusicTrackId): string { return join(this.config.outputRoot, 'music-library', `${musicIdSchema.parse(id)}.m4a`) }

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
