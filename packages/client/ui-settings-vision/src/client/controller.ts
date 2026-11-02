/** Staged image-model priorities over the Host's revision-fenced settings. */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SettingsFormModel, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell, type SettingsFieldSpec } from '@deepseek-ai/dsh-client-ui-primitives'

/** Credential-free image model selection. */
export interface Route { name: string; provider: string; model: string; enabled: boolean; reasoningEffort?: string }
/** Fields owned by the image settings page. */
export interface VisionSettings { routes: Route[]; fallback: boolean; timeoutMs: number }
/** Renderable staged values. */
export interface VisionState extends SettingsFormShell { routes: Route[]; fallback: boolean; timeout: string }
/** Renderer-injected state and actions. */
export interface VisionFace extends SettingsFormActions { hooks: { vision: SnapshotStore<VisionState> } }

function parseRoutes(text: string): Route[] | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch (_error) { return undefined /* Incomplete drafts must block saving. */ }
  if (!Array.isArray(value)) return undefined
  const routes: Route[] = []
  const items: readonly unknown[] = value
  for (const candidate of items) {
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const item = candidate as Record<string, unknown>
    if (typeof item.name !== 'string' || typeof item.provider !== 'string' || typeof item.model !== 'string' || typeof item.enabled !== 'boolean') return undefined
    if (item.reasoningEffort !== undefined && typeof item.reasoningEffort !== 'string') return undefined
    routes.push({
      name: item.name, provider: item.provider, model: item.model, enabled: item.enabled,
      ...item.reasoningEffort === undefined ? {} : { reasoningEffort: item.reasoningEffort },
    })
  }
  return routes
}

const fields: SettingsFieldSpec[] = [
  { field: 'routes', format: value => JSON.stringify(value ?? []), parse: (text) => {
    const value = parseRoutes(text)
    if (!value || value.length < 1 || value.length > 10 || !value.some(route => route.enabled)) return undefined
    if (value.some(route => !route.provider.trim() || !route.model.trim() || route.reasoningEffort?.trim() === '')) return undefined
    if (new Set(value.map(route => JSON.stringify([route.provider.trim(), route.model.trim()]))).size !== value.length) return undefined
    return { kind: 'set', value: value.map(route => ({ ...route, provider: route.provider.trim(), model: route.model.trim() })) }
  } },
  { field: 'fallback', format: value => String(value), parse: text => text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined },
  { field: 'timeoutMs', format: value => typeof value === 'number' ? String(value / 1000) : '', parse: (text) => {
    const seconds = Number(text)
    return Number.isInteger(seconds) && seconds >= 1 && seconds <= 300 ? { kind: 'set', value: seconds * 1000 } : undefined
  } },
]

/** Keeps edits local until Save and retains rejected drafts for correction. */
export class VisionController {
  private readonly form: SettingsFormModel<VisionSettings>
  private readonly store: SnapshotStore<VisionState>
  /** @param scope Host settings section for llm-vision. */
  constructor(scope: SettingsFormScope<VisionSettings>) {
    this.form = new SettingsFormModel(scope, fields)
    this.store = this.form.bind(() => ({ ...this.form.shell(), routes: parseRoutes(this.form.field('routes').text) ?? [], fallback: this.form.field('fallback').text === 'true', timeout: this.form.field('timeoutMs').text }))
  }
  /** Bind the page to its staged form.
   * @returns State and staged edits consumed by the page.
   */
  inject(): VisionFace { return { hooks: { vision: this.store }, ...this.form.actions() } }
  /** Release the settings subscription. */
  dispose(): void { this.form.dispose() }
}
