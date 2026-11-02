/** Ordered image model editor using the shared staged settings form. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { Button, Input, SettingsForm, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { Route, VisionFace } from './controller.ts'
import css from './VisionCard.module.css'

/** Slot-bound page props. */
export type VisionCardProps = PropsRuntime<'plugins.item'> & PropsLocale<'settings.vision'> & InjectFace<VisionFace>

/** Render model priorities and operational fallback controls.
 * @param props Locale, staged values and settings actions.
 * @returns Summary or editable configuration page.
 */
export function VisionCard(props: VisionCardProps) {
  const { t } = props
  const state = props.useVision(value => value)
  if (props.view === 'summary') return t('description')
  const disabled = !state.writable || state.saving
  const update = (index: number, patch: Partial<Route>) => { props.edit('routes', JSON.stringify(state.routes.map((route, at) => at === index ? { ...route, ...patch } : route))) }
  const move = (index: number, offset: number) => {
    const routes = [...state.routes]
    const other = index + offset
    if (other < 0 || other >= routes.length) return
    const current = routes[index]
    const adjacent = routes[other]
    if (current === undefined || adjacent === undefined) return
    routes[index] = adjacent
    routes[other] = current
    props.edit('routes', JSON.stringify(routes))
  }
  return <SettingsForm state={state} labels={{ unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }} onSave={props.save} onDiscard={props.discard}>
    <p className={css.hint}>{t('hint')}</p>
    <ol className={css.routes}>
      {state.routes.map((route, index) => <li className={css.route} key={route.name}>
        <div className={css.heading}>
          <strong>{index + 1}. {route.name}</strong>
          <Switch checked={route.enabled} label={`${t('enabled')} ${index + 1}`} disabled={disabled} onChange={(enabled) => { update(index, { enabled }) }} />
        </div>
        <div className={css.fields}>
          <label>{t('provider')}<Input aria-label={`${t('provider')} ${index + 1}`} value={route.provider} disabled={disabled} onChange={(event) => { update(index, { provider: event.target.value }) }} /></label>
          <label>{t('model')}<Input aria-label={`${t('model')} ${index + 1}`} value={route.model} disabled={disabled} onChange={(event) => { update(index, { model: event.target.value }) }} /></label>
        </div>
        <div className={css.actions}>
          <Button variant="outline" disabled={disabled || index === 0} aria-label={`${t('up')} ${index + 1}`} onClick={() => { move(index, -1) }}>{t('up')}</Button>
          <Button variant="outline" disabled={disabled || index === state.routes.length - 1} aria-label={`${t('down')} ${index + 1}`} onClick={() => { move(index, 1) }}>{t('down')}</Button>
        </div>
      </li>)}
    </ol>
    <div className={css.options}>
      <div className={css.heading}><label>{t('fallback')}</label><Switch checked={state.fallback} label={t('fallback')} disabled={disabled} onChange={(value) => { props.edit('fallback', String(value)) }} /></div>
      <p className={css.hint}>{t('fallbackHint')}</p>
      <label className={css.timeout}>{t('timeout')}<Input type="number" min={1} max={300} aria-label={t('timeout')} value={state.timeout} disabled={disabled} onChange={(event) => { props.edit('timeoutMs', event.target.value) }} /></label>
    </div>
    {state.invalid ? <p className={css.error} role="alert">{t('invalid')}</p> : null}
    <Button className={css.reset} disabled={disabled} onClick={() => { props.resetField('routes'); props.resetField('fallback'); props.resetField('timeoutMs') }}>{t('reset')}</Button>
  </SettingsForm>
}
