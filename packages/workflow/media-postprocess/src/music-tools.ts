/** Model-facing music selection and reusable local mixing. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { musicIdSchema } from './music-schema.ts'
import { MediaPostprocessError } from './subtitles.ts'
import type {} from './music.ts'

/** Register logged music library operations while the music service is available.
 * @param ctx Injected media, filesystem, working-directory and tool capabilities.
 */
export function installMusicTool(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'media_music',
    description: 'Reusable background music library. List imported tracks and the workflow default; import a user-supplied local audio file; select a persistent default only when the user asks (track_id=none disables it). Selection affects future plans, not approved plans. Mix adds a library track to one supplied music-free video locally, preserving narration and copying video packets. It cannot remove existing music. For a saved news plan use news_video_media action=music, which uses the frozen choice automatically. Never select or mix music without the user request or saved plan.',
    parameters: {
      action: { type: 'string', enum: ['list', 'import', 'select', 'mix'], required: true },
      scope: { type: 'string', required: true, description: 'Workflow name; use news for news videos.' },
      file: { type: 'string', description: 'Authorized local audio file for import.' },
      track_id: { type: 'string', description: 'Library track ID, or none to disable the workflow default.' },
      gain_db: { type: 'number', description: 'Music gain from -40 to -6 dB. Omit to retain the current setting.' },
      video_file: { type: 'string', description: 'One authorized local video without background music.' },
      video_url: { type: 'string', description: 'One returned HTTPS video URL without background music.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      const library = await ctx.mediaMusic.list(args.scope)
      if (args.action === 'list') return JSON.stringify(library)
      if (!exec.agent) throw new MediaPostprocessError('NO_SESSION', '请在对话中处理音乐。')
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      if (args.action === 'import') {
        if (!args.file) throw new MediaPostprocessError('MUSIC_INPUT', '请提供用户上传的音频文件。')
        const target = await ctx.fs.resolve(args.file, { cwd, signal: exec.signal })
        const bytes = await ctx.fs.readBytes(target, exec.signal, library.maxBytes)
        const track = await ctx.mediaMusic.importAudio(args.file.split(/[\\/]/u).at(-1) ?? args.file, Buffer.from(bytes).toString('base64'))
        return JSON.stringify({ state: 'imported', track })
      }
      if (args.action === 'select') {
        if (!args.track_id) throw new MediaPostprocessError('MUSIC_NOT_SELECTED', '请从音乐库选择曲目，或选择 none 关闭配乐。')
        return JSON.stringify(await ctx.mediaMusic.choose(args.scope, args.track_id === 'none' ? null : musicIdSchema.parse(args.track_id), args.gain_db ?? library.selection.gainDb))
      }
      const track = args.track_id ? library.tracks.find(item => item.id === args.track_id) : library.selection.track
      if (!track) throw new MediaPostprocessError('MUSIC_NOT_SELECTED', '请先选择音乐库中的曲目。')
      if (Boolean(args.video_file) === Boolean(args.video_url)) throw new MediaPostprocessError('MEDIA_INPUT', '请提供一个视频文件或视频地址。')
      const source = args.video_url ? { kind: 'url' as const, url: args.video_url } : args.video_file ? { kind: 'file' as const, path: args.video_file } : undefined
      if (!source) throw new MediaPostprocessError('MEDIA_INPUT', '请提供视频。')
      return JSON.stringify(await ctx.mediaPostprocess.mixMusic(exec.agent.id, cwd, source,
        { ...library.selection, track, gainDb: args.gain_db ?? library.selection.gainDb }, exec.signal))
    },
  })))
}
