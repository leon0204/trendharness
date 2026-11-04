/** Source editor keeps rejected drafts available for correction. */
import { useState, type ReactNode } from 'react'
import { Button, Input, Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { NewsSettings, NewsSource, NewsSourceId, NewsSourceKind } from '@deepseek-ai/dsh-news-collector/client'
import type { NewsActions, NewsPageProps } from './NewsPage.tsx'
import type { NewsLocaleKey } from './locales.ts'
import css from './NewsPage.module.css'

const SOURCE_KINDS: readonly NewsSourceKind[] = ['feed', 'factbase', 'xtracker', 'wallstreetcn']

/** Edit a revision-bound settings draft and keep failures inside the dialog.
 * @param props Initial settings, localized labels and durable-save action.
 * @returns Source settings dialog.
 */
export function SourceEditor({ initial, t, save, onClose }: { initial: NewsSettings; t: NewsPageProps['t']; save: NewsActions['saveSources']; onClose: () => void }): ReactNode {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<NewsLocaleKey | null>(null)
  const patch = (id: NewsSourceId, values: Partial<NewsSource>) => {
    setDraft(current => ({ ...current, sources: current.sources.map(source => source.id === id ? { ...source, ...values } : source) }))
  }
  const submit = async () => {
    setBusy(true); setError(null)
    try { const failure = await save(draft); if (failure) setError(failure); else onClose() } finally { setBusy(false) }
  }
  return <Modal open title={t('settings')} closeLabel={t('close')} description={t('sourceLimit')} onClose={() => { if (!busy) onClose() }} className={css.dialog ?? ''} contentClassName={css.dialogContent ?? ''} footer={<div className={css.actions}><Button variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={busy} onClick={() => { void submit() }}>{t(busy ? 'saving' : 'save')}</Button></div>}>
    <div className={css.editor}>
      {draft.sources.map(source => <fieldset key={source.id} disabled={busy} className={css.sourceFields}>
        <label>{t('sourceName')}<Input value={source.name} maxLength={80} onChange={(e) => { patch(source.id, { name: e.target.value }) }} /></label>
        <label>{t('category')}<Input value={source.category} maxLength={40} onChange={(e) => { patch(source.id, { category: e.target.value }) }} /></label>
        <label>{t('sourceKind')}<select value={source.kind} onChange={(e) => { patch(source.id, { kind: e.target.value as NewsSourceKind }) }}>{SOURCE_KINDS.map(kind => <option key={kind} value={kind}>{t(`kind_${kind}`)}</option>)}</select></label>
        <label>{t('speaker')}<Input value={source.speaker ?? ''} maxLength={40} placeholder={t('speakerHint')} onChange={(e) => { patch(source.id, { speaker: e.target.value || undefined }) }} /></label>
        <label className={css.urlField}>{t('sourceUrl')}<Input type="url" value={source.url} maxLength={2048} onChange={(e) => { patch(source.id, { url: e.target.value }) }} /></label>
        <div className={css.actions}><Switch checked={source.enabled} disabled={busy} label={`${t('enabled')} ${source.name}`} onChange={(enabled) => { patch(source.id, { enabled }) }} /><span>{t('enabled')}</span><Button variant="ghost" disabled={busy} onClick={() => { setDraft(current => ({ ...current, sources: current.sources.filter(item => item.id !== source.id) })) }}>{t('removeSource')}</Button></div>
      </fieldset>)}
      <Button variant="outline" disabled={busy || draft.sources.length >= 20} onClick={() => { setDraft(current => ({ ...current, sources: [...current.sources, { id: `source-${randomUUID()}` as NewsSourceId, kind: 'feed', name: '', category: '', url: '', enabled: true }] })) }}>{t('addSource')}</Button>
      <div className={css.actions}><Switch checked={draft.autoRefresh} label={t('automatic')} disabled={busy} onChange={(autoRefresh) => { setDraft(current => ({ ...current, autoRefresh })) }} /><span>{t('automatic')}</span></div>
      <label>{t('interval')}<Input type="number" min={5} max={1440} value={draft.intervalMinutes} disabled={busy} onChange={(e) => { setDraft(current => ({ ...current, intervalMinutes: Number(e.target.value) })) }} /></label>
      <p className={css.muted}>{t('automaticHint')}</p>
      {error && <p role="alert" className={css.error}>{t(error)}</p>}
    </div>
  </Modal>
}
