/** Per-workflow plan confirmation using the shared plugin settings form. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { GenerationSettingsFace } from './generation-controller.ts'
import css from './VisionCard.module.css'

/** Render the workflow summary or its generation review preference.
 * @param props Host-backed form state, actions and localized copy.
 * @returns A shared settings form with a plan-confirmation switch.
 */
export function GenerationCard(props: PropsRuntime<'plugins.item'> & PropsLocale<'settings.vision'> & InjectFace<GenerationSettingsFace>) {
  const { t } = props
  const state = props.useGeneration(value => value)
  if (props.view === 'summary') return t('generationDescription')
  return <SettingsForm state={state} labels={{ unavailable: t('generationUnavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }} onSave={props.save} onDiscard={props.discard}>
    <div className={css.heading}>
      <label>{t('confirmation')}</label>
      <Switch checked={state.requireConfirmation} label={t('confirmation')} disabled={!state.writable || state.saving}
        onChange={(value) => { props.edit('requireConfirmation', String(value)) }} />
    </div>
    <p className={css.hint}>{t('confirmationHint')}</p>
  </SettingsForm>
}
