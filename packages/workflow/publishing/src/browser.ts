/** An owned, persistent Chromium process that remains open for manual publishing. */
import { spawn } from 'node:child_process'
import { mkdir, open, readFile, access, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser } from 'playwright-core'
import { PublishingError } from './input.ts'

/** Deployment paths and bounded waits; no default Chrome channel or personal profile. */
export interface BrowserConfig {
  /** Dedicated local directory holding browser state, screenshots and drafts. */
  stateRoot: string
  /** Absolute path to Playwright's bundled Chromium executable. */
  executablePath: string
  /** Maximum time for Chromium to expose its loopback debugging endpoint. */
  launchTimeoutMs: number
  /** Maximum time for a single page phase. */
  stepTimeoutMs: number
  /** Maximum time for upload completion. */
  uploadTimeoutMs: number
  /** Interval between read-only page checks. */
  pollIntervalMs: number
}

/** Serialize browser writers while leaving human browser control available.
 * @param root Dedicated publishing data directory.
 * @returns Lock disposer; a stale lock requires checking the owner before removal.
 */
export async function lockBrowser(root: string): Promise<() => Promise<void>> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const lock = join(root, 'automation.lock')
  try { await mkdir(lock, { mode: 0o700 }) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw new PublishingError('BUSY', `已有发布脚本占用浏览器。确认没有运行中的脚本后才可移除 ${lock}。`)
    throw error
  }
  return () => rm(lock, { recursive: true })
}

async function connect(profile: string): Promise<Browser | undefined> {
  let endpoint: string
  try {
    const [port, socket] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
    if (!port || !/^\d+$/.test(port) || !socket?.startsWith('/devtools/browser/')) return undefined
    endpoint = `ws://127.0.0.1:${port}${socket}`
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  try { return await chromium.connectOverCDP(endpoint, { timeout: 1000 }) }
  catch (_staleEndpoint) { return undefined } // Chromium retains its endpoint file after a normal exit.
}

/** Attach to the owned browser or start it with the same credential-store flags on every launch.
 * @param config Dedicated profile location, Chromium executable and launch budget.
 * @param signal Cancels waiting; a launched browser remains available to the user.
 * @returns CDP client. Calling close disconnects this client, not the independently launched Chromium.
 */
export async function openBrowser(config: BrowserConfig, signal: AbortSignal): Promise<Browser> {
  signal.throwIfAborted()
  const profile = join(config.stateRoot, 'profile')
  await mkdir(profile, { recursive: true, mode: 0o700 })
  const existing = await connect(profile)
  if (existing) return existing
  try { await access(config.executablePath) }
  catch (_missingExecutable) { throw new PublishingError('BROWSER_UNAVAILABLE', '找不到配置的 Playwright Chromium，请检查 executablePath。') }
  const log = await open(join(config.stateRoot, 'browser.log'), 'a', 0o600)
  const child = spawn(config.executablePath, [
    `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--password-store=basic', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
    '--window-size=1440,1000', 'about:blank',
  ], { detached: true, stdio: ['ignore', log.fd, log.fd] })
  let spawnError: Error | undefined
  child.on('error', (error) => { spawnError = error })
  child.unref()
  await log.close()
  const deadline = Date.now() + config.launchTimeoutMs
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (spawnError || child.exitCode !== null) throw new PublishingError('BROWSER_UNAVAILABLE', 'Chromium 启动失败或专用配置被其他进程占用；请检查 browser.log。')
    const browser = await connect(profile)
    if (browser) return browser
    await delay(config.pollIntervalMs, undefined, { signal })
  }
  throw new PublishingError('BROWSER_UNAVAILABLE', 'Chromium 启动超时；保留日志，未开始上传。')
}
