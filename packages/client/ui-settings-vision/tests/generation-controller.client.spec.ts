/** Workflow confirmation settings save independently and survive reopening the card. */
import { expect, it, vi } from 'vitest'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { GenerationSettingsController, type GenerationSettings } from '../src/client/generation-controller.ts'

function fixture() {
  const host = stubConfigForm<GenerationSettings>()
  const value = { requireConfirmation: true }
  host.publish({ status: 'ready', writable: true, revision: 7, value, base: value, user: {} })
  const controller = new GenerationSettingsController(host.scope)
  return { host, controller, face: controller.inject() }
}
it('saves only the selected workflow and reads the persisted preference when reopened', async () => {
  const news = fixture(), drama = fixture()
  news.face.edit('requireConfirmation', 'false')
  expect(news.host.mutate).not.toHaveBeenCalled()
  news.face.save()
  await vi.waitFor(() => {
    expect(news.host.mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['requireConfirmation'], value: false },
    ], 7)
  })
  expect(drama.host.mutate).not.toHaveBeenCalled()
  expect(drama.face.hooks.generation.getSnapshot().requireConfirmation).toBe(true)
  news.host.publish({ revision: 8, value: { requireConfirmation: false }, user: { requireConfirmation: false } })
  news.controller.dispose()
  const reopened = new GenerationSettingsController(news.host.scope)
  expect(reopened.inject().hooks.generation.getSnapshot()).toMatchObject({ requireConfirmation: false, dirty: false })
  reopened.dispose(); drama.controller.dispose()
})
it('retains a refused edit and lets the user discard it', async () => {
  const { host, controller, face } = fixture()
  host.mutate.mockResolvedValue(false)
  face.edit('requireConfirmation', 'false')
  face.save()
  await vi.waitFor(() => {
    expect(face.hooks.generation.getSnapshot()).toMatchObject({ failed: true, dirty: true, requireConfirmation: false })
  })
  face.discard()
  expect(face.hooks.generation.getSnapshot()).toMatchObject({ dirty: false, requireConfirmation: true })
  controller.dispose()
})
