import { expect, it, vi } from 'vitest'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { MarketingSettingsController, type MarketingSettings } from '../src/client/marketing-controller.ts'

const quality = { videoModel: 'seedance-2-0', videoResolution: 'fhd', imageModel: 'nano2', imageResolution: 'hd', exportResolution: 'fhd' }
function fixture() {
  const host = stubConfigForm<MarketingSettings>()
  const value = { requireConfirmation: false, quality }
  host.publish({ status: 'ready', writable: true, revision: 7, value, base: value, user: {} })
  const controller = new MarketingSettingsController(host.scope)
  return { host, controller, face: controller.inject() }
}
it('stages quality with confirmation and reloads accepted values', async () => {
  const { host, controller, face } = fixture()
  const changed = { ...quality, videoResolution: 'uhd', exportResolution: 'uhd' }
  face.edit('quality', JSON.stringify(changed))
  face.edit('requireConfirmation', 'true')
  expect(host.mutate).not.toHaveBeenCalled()
  face.save()
  await vi.waitFor(() => { expect(host.mutate).toHaveBeenCalledWith([
    { op: 'set', path: ['quality'], value: changed }, { op: 'set', path: ['requireConfirmation'], value: true },
  ], 7) })
  host.publish({ revision: 8, value: { quality: changed, requireConfirmation: true },
    user: { quality: changed, requireConfirmation: true } })
  controller.dispose()
  const reopened = new MarketingSettingsController(host.scope)
  expect(reopened.inject().hooks.marketing.getSnapshot()).toMatchObject({ quality: changed, requireConfirmation: true, dirty: false })
  reopened.dispose()
})
it.each([
  { videoModel: '' }, { imageModel: 'auto' }, { videoModel: 'bad model' },
  { videoResolution: 'sd' }, { imageResolution: 'sd' }, { exportResolution: 'auto' },
  { videoResolution: 'uhd', exportResolution: 'fhd' },
])('blocks invalid quality without losing the draft: %j', (patch) => {
  const { host, controller, face } = fixture()
  const draft = { ...quality, ...patch }
  face.edit('quality', JSON.stringify(draft))
  face.save()
  expect(host.mutate).not.toHaveBeenCalled()
  expect(face.hooks.marketing.getSnapshot()).toMatchObject({ invalid: true, quality: draft })
  face.discard()
  expect(face.hooks.marketing.getSnapshot()).toMatchObject({ invalid: false, dirty: false, quality })
  controller.dispose()
})
it('retains quality after a refused save', async () => {
  const { host, controller, face } = fixture()
  const changed = { ...quality, imageResolution: 'uhd' }
  host.mutate.mockResolvedValue(false)
  face.edit('quality', JSON.stringify(changed))
  face.save()
  await vi.waitFor(() => { expect(face.hooks.marketing.getSnapshot()).toMatchObject({ failed: true, dirty: true, quality: changed }) })
  controller.dispose()
})
