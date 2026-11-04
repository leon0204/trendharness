/** Workflow music selection uses retained library data and explicit save actions. */
import { useState, type ReactNode } from 'react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MusicTrackId } from '@deepseek-ai/dsh-media-postprocess/client'
import type { NewsPageProps } from './NewsPage.tsx'
import type { NewsLocaleKey } from './locales.ts'
import css from './NewsPage.module.css'

/** Browser-owned file selection; all library changes are delegated to the Host. */
export interface MusicActions {
  importMusic: (file: File, maxBytes: number) => Promise<NewsLocaleKey | null>
  selectMusic: (id: MusicTrackId | null, gainDb: number) => Promise<NewsLocaleKey | null>
  previewMusic: (id: MusicTrackId) => Promise<string | null>
}

/** Display audio upload, preview and the default used by new news plans.
 * @param props Resource hook, localized copy and library actions.
 * @returns Music editor; failed changes keep the library and selection visible.
 */
export function MusicPicker(
  { t, useResource, importMusic, selectMusic, previewMusic, onClose }: NewsPageProps & { onClose: () => void },
): ReactNode {
  const [revision, setRevision] = useState(0)
  const resource = useResource<'news-music'>(`dsh-resource://news-music/library?revision=${revision}`)
  const library = resource.value
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<NewsLocaleKey | null>(null)
  const [preview, setPreview] = useState<{ id: MusicTrackId; url: string } | null>(null)
  const [gain, setGain] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [uploads, setUploads] = useState<{ done: number; total: number } | null>(null)
  const [uploadErrors, setUploadErrors] = useState<string[]>([])
  const run = async (work: () => Promise<NewsLocaleKey | null>) => {
    setPending(true); setError(null)
    try { const failure = await work(); setError(failure) }
    finally { setPending(false); setRevision(value => value + 1) }
  }
  const upload = async (files: File[], maxBytes: number) => {
    setUploadErrors([])
    setUploads({ done: 0, total: files.length })
    await run(async () => {
      for (const [index, file] of files.entries()) {
        const failure = await importMusic(file, maxBytes)
        if (failure) setUploadErrors(previous => [...previous, `${file.name}: ${t(failure)}`])
        setUploads({ done: index + 1, total: files.length })
      }
      return null
    })
  }
  const play = async (id: MusicTrackId) => {
    setPending(true); setError(null)
    try { const url = await previewMusic(id); if (url) setPreview({ id, url }); else setError('musicError') }
    finally { setPending(false) }
  }
  const matchingTracks = library?.tracks.filter(track => track.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? []
  return <Modal open title={t('musicTitle')} closeLabel={t('close')} onClose={onClose} className={css.dialog ?? ''} contentClassName={css.dialogContent ?? ''}>
    <p className={css.muted}>{t('musicHint')}</p>
    {(error || resource.status === 'failed') && <p role="alert" className={css.error}>{t(error ?? 'musicError')} <Button variant="ghost" onClick={() =>{  setRevision(value => value + 1) }}>{t('retry')}</Button></p>}
    {!library && resource.status !== 'failed' && <div className={css.skeleton} aria-busy="true" />}
    {library && <>
      <label className={css.musicUpload}>{t('musicUpload')}
        <input type="file" multiple accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac" disabled={pending} aria-label={t('musicUpload')}
          onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files, library.maxBytes) }} />
      </label>
      <p className={css.muted}>{t('musicLimit', { mb: Math.floor(library.maxBytes / 1048576) })}</p>
      {uploads && <p role="status">{t('musicProgress', { done: uploads.done, total: uploads.total })}</p>}
      {uploadErrors.length > 0 && <div role="alert">{uploadErrors.map((failure, index) => <p className={css.error} key={index}>{failure}</p>)}</div>}
      <p>{t('musicSelected', { name: library.selection.track?.name ?? t('musicOff') })}</p>
      <label className={css.musicGain}>{t('musicVolume')} <input type="range" min={-40} max={-6} step={1} value={gain ?? library.selection.gainDb} disabled={pending} onChange={(event) =>{  setGain(Number(event.target.value)) }} /> {t('musicLevel', { gain: gain ?? library.selection.gainDb })}</label>
      <div className={css.actions}>
        <Button variant="outline" disabled={pending} onClick={() => { void run(() => selectMusic(null, gain ?? library.selection.gainDb)) }}>{t('musicOff')}</Button>
        <Button variant="outline" disabled={pending || gain === null} onClick={() => { void run(() => selectMusic(library.selection.track?.id ?? null, gain ?? library.selection.gainDb)) }}>{t('save')}</Button>
      </div>
      {!library.tracks.length && <p>{t('musicEmpty')}</p>}
      <p>{t('musicCount', { count: library.tracks.length })}</p>
      <Input type="search" aria-label={t('musicSearch')} placeholder={t('musicSearch')} value={search} maxLength={160} onChange={(event) =>{  setSearch(event.target.value) }} />
      {library.tracks.length > 0 && !matchingTracks.length && <p>{t('musicNoMatches')}</p>}
      <div className={css.articles}>{matchingTracks.map(track => <article key={track.id} className={css.article}>
        <p>{track.name} · {t('musicSeconds', { seconds: Math.round(track.durationSeconds) })}</p>
        <div className={css.actions}>
          <Button variant="ghost" disabled={pending} onClick={() => { void play(track.id) }}>{t('musicPreview')}</Button>
          <Button variant={library.selection.track?.id === track.id ? 'primary' : 'outline'} disabled={pending} onClick={() => { void run(() => selectMusic(track.id, gain ?? library.selection.gainDb)) }}>{t(library.selection.track?.id === track.id ? 'musicUsing' : 'musicUse')}</Button>
        </div>
        {preview?.id === track.id && <audio controls src={preview.url} className={css.musicAudio} aria-label={track.name} />}
      </article>)}</div>
    </>}
  </Modal>
}
