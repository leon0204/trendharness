/** Prepare the local web profile's writable configuration layers; does not launch an application. */
import { mkdir, readFile, writeFile, lstat, readlink, symlink, rename } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const home = process.env.DSH_HOME
if (!home) throw new Error('DSH_HOME must name the local TrendHarness state directory')
const profile = join(home, 'profiles', 'web')
const bundleName = '@trendharness/local-config'
const source = fileURLToPath(new URL('./profile-bundle', import.meta.url))
const target = join(profile, 'node_modules', bundleName)
await mkdir(dirname(target), { recursive: true })
let existing
try { existing = await lstat(target) } catch (error) { if (error.code !== 'ENOENT') throw error }
if (existing) {
  if (!existing.isSymbolicLink() || resolve(dirname(target), await readlink(target)) !== source) throw new Error(`Local configuration bundle already exists at ${target}; inspect it before replacing it`)
} else await symlink(source, target, 'dir')
const manifestPath = join(profile, 'package.json')
let manifest
try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')) } catch (error) {
  if (error.code !== 'ENOENT') throw error
  manifest = { name: 'trendharness-local-web', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } } }
}
if (!Array.isArray(manifest.dsh?.profile?.bundles)) throw new Error('Local web profile has no valid bundle list')
if (!manifest.dsh.profile.bundles.includes(bundleName)) {
  manifest.dsh.profile.bundles.push(bundleName)
  const temporary = manifestPath + `.trend-${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  await rename(temporary, manifestPath)
}
try { await writeFile(join(profile, 'cordis.yml'), '[]\n', { flag: 'wx' }) } catch (error) { if (error.code !== 'EEXIST') throw error }
