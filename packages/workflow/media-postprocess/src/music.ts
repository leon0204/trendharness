/** Durable music library shared by workflow plans and the news-page picker. */
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { musicIdSchema, musicTrackSchema, musicChoiceSchema } from './music-schema.ts'
import { MediaPostprocessError } from './subtitles.ts'
import type { MusicChoice, MusicConfig, MusicSnapshot, MusicTrack, MusicTrackId } from './music-types.ts'
import type {} from './index.ts'

type MusicScope = Branded<'MusicScope'>
const scopeSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).transform(value => brandString<MusicScope>(value))
const domainDefinition = defineDomain({ name: 'media_music', version: 1, tables: {
  tracks: domainTable<MusicTrackId, MusicTrack>(musicTrackSchema),
  defaults: domainTable<MusicScope, MusicChoice>(musicChoiceSchema),
} })
declare module '@deepseek-ai/cordis' {
  interface Context { /** Reusable imported music and per-workflow defaults. */ mediaMusic: MediaMusic }
}

/** Imports are bounded and serialized; changing defaults never mutates saved plans. */
export class MediaMusic extends TypertRemoteService {
  static inject = ['storageDomain', 'mediaPostprocess']
  private readonly ready: Promise<Domain<typeof domainDefinition>>
  private queue: Promise<unknown> = Promise.resolve()
  private readonly stopping = new AbortController()

  constructor(ctx: Context, private readonly config: MusicConfig) {
    super(ctx, 'mediaMusic')
    this.ready = ctx.storageDomain.open(domainDefinition)
    ctx.effect(() => async () => {
      this.stopping.abort(new MediaPostprocessError('MUSIC_STOPPED', '音乐库已停止，请重新打开后重试。'))
      await this.queue.catch((_error: unknown) => { /* The calling operation already reported this failure. */ })
      await (await this.ready).close()
    })
  }

  /** Read available tracks and the persistent default for a workflow.
   * @param scope Workflow name, such as news.
   * @returns Retained choices; an unconfigured workflow has no music.
   */
  @Remote
  async list(scope: string): Promise<MusicSnapshot> {
    const key = scopeSchema.parse(scope)
    const domain = await this.ready
    return { tracks: [...domain.table('tracks').entries()].map(([, track]) => track), maxBytes: this.config.maxBytes,
      selection: domain.table('defaults').get(key) ?? { track: null, gainDb: this.config.defaultGainDb, fadeSeconds: this.config.fadeSeconds } }
  }

  /** Save a workflow default after validating the selected imported track.
   * @param scope Workflow name; selection only affects future plans.
   * @param trackId Library identity, or null to disable music.
   * @param gainDb Music level relative to normalized audio, from -40 to -6 dB.
   * @returns Durable choice; failure leaves the previous default unchanged.
   */
  @Remote
  choose(scope: string, trackId: MusicTrackId | null, gainDb: number): Promise<MusicChoice> {
    return this.mutate(async () => {
      const domain = await this.ready
      const key = scopeSchema.parse(scope)
      const track = trackId === null ? null : domain.table('tracks').get(musicIdSchema.parse(trackId))
      if (track === undefined) throw new MediaPostprocessError('MUSIC_NOT_FOUND', '这首音乐不在库中，请重新选择。')
      const choice = musicChoiceSchema.parse({ track, gainDb, fadeSeconds: this.config.fadeSeconds })
      await domain.table('defaults').put(key, choice)
      return choice
    })
  }

  /** Import an uploaded audio file; decoding and probing precede library publication.
   * @param name User-facing filename; never used as a filesystem path.
   * @param base64 Exact file bytes encoded as base64, bounded before decoding.
   * @returns Stable content identity; importing identical bytes does not duplicate a track.
   */
  @Remote
  importAudio(name: string, base64: string): Promise<MusicTrack> {
    return this.mutate(async () => {
      const label = z.string().trim().min(1).max(160).parse(name)
      if (base64.length > Math.ceil(this.config.maxBytes / 3) * 4) {
        throw new MediaPostprocessError('MUSIC_SIZE', '音乐文件过大，请上传限制以内的音频文件。')
      }
      const bytes = Buffer.from(base64, 'base64')
      if (!bytes.length || bytes.length > this.config.maxBytes) throw new MediaPostprocessError('MUSIC_SIZE', '音乐文件为空或超过限制。')
      // Canonical round-tripping rejects malformed input without a recursive regex over large uploads.
      if (bytes.toString('base64') !== base64) throw new MediaPostprocessError('MUSIC_ENCODING', '音乐上传编码无效，请重新选择原音频文件。')
      const domain = await this.ready
      const retained = domain.table('tracks').get(musicIdSchema.parse(`music-${createHash('sha256').update(bytes).digest('hex')}`))
      if (retained) return retained
      if ([...domain.table('tracks').entries()].map(([, track]) => track).length >= this.config.maxTracks) throw new MediaPostprocessError('MUSIC_LIMIT', '音乐库已满，请调整配置的曲目数量上限。')
      const track = await this.ctx.mediaPostprocess.importMusic(label, bytes, this.config, this.stopping.signal)
      const existing = domain.table('tracks').get(track.id)
      if (existing) return existing
      await domain.table('tracks').put(track.id, track)
      return track
    })
  }

  /** Return a normalized, bounded audio preview from the retained library.
   * @param id Existing track identity.
   * @returns M4A data URL suitable for an audio element; arbitrary host paths are not accepted.
   */
  @Remote
  async preview(id: MusicTrackId): Promise<string> {
    const track = (await this.ready).table('tracks').get(musicIdSchema.parse(id))
    if (!track) throw new RemoteError('media-music/failed', '音乐不存在，请重新选择。', { reason: 'MUSIC_NOT_FOUND' })
    return this.ctx.mediaPostprocess.musicPreview(track.id, this.config.maxBytes, this.stopping.signal)
  }

  private mutate<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      this.stopping.signal.throwIfAborted()
      try { return await work() } catch (error) {
        if (error instanceof MediaPostprocessError || error instanceof z.ZodError) {
          throw new RemoteError('media-music/failed', '音乐操作未完成，请检查文件或选择后重试。', { reason: error instanceof MediaPostprocessError ? error.code : 'INVALID_INPUT' })
        }
        throw error
      }
    })
    this.queue = run.catch((_error: unknown) => { /* Each caller owns the error; later independent edits remain available. */ })
    return run
  }
}
