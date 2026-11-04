/** Media model, resolution and confirmation preferences using the shared settings form. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { Input, SettingsForm, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MarketingSettingsFace, QualityDraft } from './marketing-controller.ts'
import css from './VisionCard.module.css'

/** Render the marketing preference summary or staged settings.
 * @param props Host-backed state, actions and locale-owned copy.
 * @returns The plugin summary or configuration page.
 */
export function MarketingCard(props: PropsRuntime<'plugins.item'> & PropsLocale<'settings.vision'> & InjectFace<MarketingSettingsFace>) {
  const { t } = props
  const state = props.useMarketing(value => value)
  if (props.view === 'summary') return t('marketingDescription')
  const disabled = !state.writable || state.saving
  const quality = state.quality
  const update = (field: keyof QualityDraft, value: string) => { props.edit('quality', JSON.stringify({ ...quality, [field]: value })) }
  return <SettingsForm state={state} labels={{ unavailable: t('marketingUnavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }} onSave={props.save} onDiscard={props.discard}>
    <div className={css.heading}>
      <label>{t('confirmation')}</label>
      <Switch checked={state.requireConfirmation} label={t('confirmation')} disabled={!state.writable || state.saving} onChange={(value) => { props.edit('requireConfirmation', String(value)) }} />
    </div>
    <p className={css.hint}>{t('confirmationHint')}</p>
    <p className={css.hint}>{t('marketingHint')}</p>
    {state.defaultDurationSeconds !== undefined && <p className={css.hint}>{t('planningDefaults', { seconds: state.defaultDurationSeconds })}</p>}
    <p className={css.hint}>{t('agentModelSelection')}</p>
    {state.resolutionCeiling && <p className={css.hint}>{t('resolutionCeiling', { tier: state.resolutionCeiling })}</p>}
    {quality && <div className={css.fields}>
      <label>{t('videoModel')}
        <Input aria-label={t('videoModel')} value={quality.videoModel} disabled={disabled}
          onChange={(event) => { update('videoModel', event.target.value) }} />
      </label>
      {(['videoResolution', 'imageResolution', 'exportResolution'] as const).map(field => <label key={field}>{t(field)}
        <select className={css.select} aria-label={t(field)} value={quality[field]} disabled={disabled}
          onChange={(event) => { update(field, event.target.value) }}>
          <option value="hd">{t(field === 'imageResolution' ? 'image2k' : 'video720')}</option>
          {field !== 'imageResolution' && state.resolutionCeiling !== 'hd' && <option value="fhd">{t('video1080')}</option>}
          {(!state.resolutionCeiling || state.resolutionCeiling === 'uhd') && <option value="uhd">{t(field === 'imageResolution' ? 'image4k' : 'video4k')}</option>}
        </select>
      </label>)}
    </div>}
    {quality && <details className={css.options}>
      <summary>{t('explicitModelDefaults')}</summary>
      <p className={css.hint}>{t('explicitModelHint')}</p>
      <div className={css.fields}>
        <label>{t('imageModel')}
          <Input aria-label={t('imageModel')} value={quality.imageModel} disabled={disabled}
            onChange={(event) => { update('imageModel', event.target.value) }} />
        </label>
      </div>
    </details>}
    <p className={`${css.hint} ${css.options}`}>{t('qualityHint')}</p>
    {state.invalid ? <p className={css.error} role="alert">{t('qualityInvalid')}</p> : null}
  </SettingsForm>
}
