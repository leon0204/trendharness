/** Staged media quality and confirmation backed by the Host configuration service. */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SettingsFormModel, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'

/** Marketing fields exposed by the Host settings schema. */
export interface MarketingSettings { requireConfirmation: boolean; quality: QualityDraft; defaultDurationSeconds: number; resolutionCeiling?: 'hd' | 'fhd' | 'uhd' }
/** Editable provider codes and resolution tiers, including incomplete model names. */
export interface QualityDraft {
  videoModel: string
  videoResolution: string
  imageModel: string
  imageResolution: string
  exportResolution: string
}
/** Renderable preference and shared form status. */
export interface MarketingSettingsState extends SettingsFormShell {
  requireConfirmation: boolean
  quality: QualityDraft | undefined
  defaultDurationSeconds: number | undefined
  resolutionCeiling: string | undefined
}
/** Settings actions and observable state injected into the card. */
export interface MarketingSettingsFace extends SettingsFormActions { hooks: { marketing: SnapshotStore<MarketingSettingsState> } }

function readQuality(text: string): QualityDraft | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch (_error) { return undefined /* Incomplete drafts block saving. */ }
  if (typeof value !== 'object' || value === null) return undefined
  const item = value as Record<string, unknown>
  if (typeof item.videoModel !== 'string' || typeof item.videoResolution !== 'string'
    || typeof item.imageModel !== 'string' || typeof item.imageResolution !== 'string'
    || typeof item.exportResolution !== 'string') return undefined
  return { videoModel: item.videoModel, videoResolution: item.videoResolution,
    imageModel: item.imageModel, imageResolution: item.imageResolution, exportResolution: item.exportResolution }
}

function validQuality(value: QualityDraft, ceiling?: string): boolean {
  const tiers = ['hd', 'fhd', 'uhd']
  const model = (code: string) => code !== 'auto' && code.length <= 100 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(code)
  if (ceiling && [value.videoResolution, value.imageResolution, value.exportResolution]
    .some(tier => tiers.indexOf(tier) > tiers.indexOf(ceiling))) return false
  return model(value.videoModel) && model(value.imageModel) && tiers.includes(value.videoResolution)
    && tiers.includes(value.exportResolution) && ['hd', 'uhd'].includes(value.imageResolution)
    && tiers.indexOf(value.exportResolution) >= tiers.indexOf(value.videoResolution)
}

/** Keeps settings staged until Save and preserves failed edits. */
export class MarketingSettingsController {
  private readonly form: SettingsFormModel<MarketingSettings>
  private readonly store: SnapshotStore<MarketingSettingsState>
  /** @param scope Marketing settings served by the active Host. */
  constructor(scope: SettingsFormScope<MarketingSettings>) {
    this.form = new SettingsFormModel(scope, [
      { field: 'requireConfirmation', format: value => String(value),
        parse: text => text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined },
      { field: 'quality', format: value => value === undefined ? '' : JSON.stringify(value), parse: (text) => {
        const value = readQuality(text)
        return value && validQuality(value, scope.getSnapshot().value?.resolutionCeiling) ? { kind: 'set', value } : undefined
      } },
    ])
    this.store = this.form.bind(() => ({ ...this.form.shell(),
      resolutionCeiling: scope.getSnapshot().value?.resolutionCeiling,
      defaultDurationSeconds: scope.getSnapshot().value?.defaultDurationSeconds,
      requireConfirmation: this.form.field('requireConfirmation').text === 'true', quality: readQuality(this.form.field('quality').text) }))
  }
  /** Bind state and actions to the settings card.
   * @returns Staged form controls and one observable preference.
   */
  inject(): MarketingSettingsFace { return { hooks: { marketing: this.store }, ...this.form.actions() } }
  /** Release the settings subscription. */
  dispose(): void { this.form.dispose() }
}
