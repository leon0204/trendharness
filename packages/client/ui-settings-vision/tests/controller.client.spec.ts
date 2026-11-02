import { expect, it, vi } from 'vitest'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { VisionController, type VisionSettings } from '../src/client/controller.ts'
const routes = ['agnes', 'glm', 'ds'].map(name => ({ name, provider: name, model: 'vision', enabled: true }))
function fixture(writable = true) {
  const host = stubConfigForm<VisionSettings>()
  host.publish({ status: 'ready', writable, revision: 7, value: { routes, fallback: true, timeoutMs: 120000 }, base: { routes, fallback: true, timeoutMs: 120000 }, user: {} })
  const controller = new VisionController(host.scope)
  return { host, face: controller.inject(), controller }
}
it('stages ordering, fallback and timeout in one revision-fenced save', async () => {
  const { host, face, controller } = fixture()
  face.edit('routes', JSON.stringify([...routes].reverse()))
  face.edit('fallback', 'false'); face.edit('timeoutMs', '60')
  expect(host.mutate).not.toHaveBeenCalled()
  face.save()
  await vi.waitFor(() =>{  expect(host.mutate).toHaveBeenCalledWith([
    { op: 'set', path: ['routes'], value: [...routes].reverse() },
    { op: 'set', path: ['fallback'], value: false },
    { op: 'set', path: ['timeoutMs'], value: 60000 },
  ], 7) })
  controller.dispose()
})
it('blocks disabled-only priorities and retains edits after a refused save', async () => {
  const { host, face, controller } = fixture()
  face.edit('routes', JSON.stringify(routes.map(route => ({ ...route, enabled: false }))))
  face.save(); expect(host.mutate).not.toHaveBeenCalled()
  expect(face.hooks.vision.getSnapshot().invalid).toBe(true)
  face.edit('routes', JSON.stringify([...routes].reverse()))
  host.mutate.mockResolvedValue(false)
  face.save()
  await vi.waitFor(() =>{  expect(face.hooks.vision.getSnapshot()).toMatchObject({ failed: true, dirty: true }) })
  expect(face.hooks.vision.getSnapshot().routes[0]!.provider).toBe('ds')
  controller.dispose()
})
it('discards unsaved changes and exposes read-only state', () => {
  const { face, controller } = fixture(false)
  expect(face.hooks.vision.getSnapshot().writable).toBe(false)
  face.edit('timeoutMs', '30'); face.discard()
  expect(face.hooks.vision.getSnapshot()).toMatchObject({ dirty: false, timeout: '120' })
  controller.dispose()
})
