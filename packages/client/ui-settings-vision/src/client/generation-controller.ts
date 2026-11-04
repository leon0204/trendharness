/** Shared staged review preference for news and short-drama production. */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SettingsFormModel, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'

/** Review preference exposed by each workflow's Host configuration. */
export interface GenerationSettings { requireConfirmation: boolean }
/** Renderable confirmation preference and form status. */
export interface GenerationSettingsState extends SettingsFormShell { requireConfirmation: boolean }
/** Workflow settings actions and observable preference. */
export interface GenerationSettingsFace extends SettingsFormActions { hooks: { generation: SnapshotStore<GenerationSettingsState> } }

/** Stages one workflow's review policy until Save, without changing other settings. */
export class GenerationSettingsController {
  private readonly form: SettingsFormModel<GenerationSettings>
  private readonly store: SnapshotStore<GenerationSettingsState>
  /** @param scope One workflow's Host-backed configuration. */
  constructor(scope: SettingsFormScope<GenerationSettings>) {
    this.form = new SettingsFormModel(scope, [{ field: 'requireConfirmation', format: value => String(value),
      parse: text => text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined }])
    this.store = this.form.bind(() => ({ ...this.form.shell(), requireConfirmation: this.form.field('requireConfirmation').text === 'true' }))
  }
  /** Bind the staged preference to a plugin card.
   * @returns Observable state and shared save/discard actions.
   */
  inject(): GenerationSettingsFace { return { hooks: { generation: this.store }, ...this.form.actions() } }
  /** Release the Host settings subscription. */
  dispose(): void { this.form.dispose() }
}
