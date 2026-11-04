/** Deterministic Douyin upload, copy, cover and AI-declaration adapter; final publication remains manual. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Browser, Page, Locator } from 'playwright-core'
import { openBrowser, lockBrowser, type BrowserConfig } from './browser.ts'
import { PublishingError, validateCopy, descriptionOf, type PublishCopy } from './input.ts'

/** Public creator upload entry verified against the authenticated site. */
export const uploadUrl = 'https://creator.douyin.com/creator-micro/content/upload?enter_from=dou_web'
const declarationTitle = '对作品内容添加声明'
const declaration = '内容由AI生成'

/** Persisted evidence of an attempt, never a claim of publication. */
export interface PublishResult {
  /** Success only means the browser form was filled and read back. */
  state: 'awaiting_manual_publish' | 'error' | 'login_ready'
  /** Last completed or attempted form phase. */
  stage: string
  /** Local evidence directory. */
  reportFile: string
  /** Screenshots taken after readback, or immediately after failure. */
  screenshots: string[]
  /** Current browser location, if a page was opened. */
  pageUrl?: string
  /** Source video digest; absent for login-only or invalid input. */
  sha256?: string
  /** Exact fields verified in the UI, present only for a fully filled form. */
  verified?: { title: string; caption: string; tags: string[]; aiDeclaration: string; uploadCompleted: true; cover: 'first-ai-recommended' }
  /** Human-actionable stopping reason; the browser remains open. */
  error?: { code: string; message: string }
}

/** Stop on visible login or security challenges without interacting with them.
 * @param page Page being filled, including visible verification frames.
 * @returns Resolution only while automated form actions remain allowed.
 */
export async function assertNoChallenge(page: Page): Promise<void> {
  if (await page.getByText('扫码登录', { exact: true }).isVisible() || await page.getByRole('button', { name: '登录', exact: true }).isVisible()) {
    throw new PublishingError('LOGIN_REQUIRED', '请在已保留的专用浏览器里登录，再重新运行。未自动提交表单。')
  }
  for (const frame of page.frames()) {
    if (frame !== page.mainFrame() && !await (await frame.frameElement()).isVisible()) continue
    const challenge = frame.getByText(/拖动滑块|滑动滑块|请完成.{0,8}验证|请依次点击|安全验证|访问过于频繁|验证你的身份/)
    for (const item of await challenge.all()) {
      if (await item.isVisible()) throw new PublishingError('VERIFICATION_REQUIRED', '页面要求安全验证。自动操作已停止，请手动处理后重新运行。')
    }
  }
  for (const label of ['参数错误', '封面诊断失败', '上传失败', '视频上传失败', '保存失败']) {
    const failures = page.getByText(label, { exact: true })
    for (const failure of await failures.all()) {
      if (await failure.isVisible()) throw new PublishingError('PAGE_REPORTED_ERROR', `抖音页面显示“${label}”。保留已填写内容，请手动检查；本次不算完成。`)
    }
  }
}

async function waitUntil(page: Page, ready: () => Promise<boolean>, label: string, ms: number,
  config: BrowserConfig, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + ms
  do {
    signal.throwIfAborted()
    await assertNoChallenge(page)
    if (await ready()) return
    await delay(Math.min(config.pollIntervalMs, Math.max(1, deadline - Date.now())), undefined, { signal })
  } while (Date.now() < deadline)
  throw new PublishingError('TIMEOUT', `${label}超时；已停止，请查看截图。`)
}

async function click(page: Page, target: Locator, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  await assertNoChallenge(page)
  if (await target.count() !== 1) throw new PublishingError('PAGE_CHANGED', '目标控件缺失或不唯一，停止以免点击错误控件。')
  await target.click()
}

function normalized(text: string): string { return text.replace(/[\u200B-\u200D\uFEFF]/gu, '').replace(/\u00a0/gu, ' ').trim() }

/** Fill an already selected page; no final-publish action is implemented.
 * @param page A new page in the dedicated browser, never an unrelated user draft.
 * @param copy Previously validated video and copy.
 * @param config Time budgets.
 * @param signal Stops dependent actions on cancellation.
 * @param progress Records the current phase for diagnostics.
 * @returns Copy read back from the completed form and its AI declaration.
 */
export async function fillDouyin(page: Page, copy: PublishCopy, config: BrowserConfig, signal: AbortSignal,
  progress: (stage: string) => void): Promise<NonNullable<PublishResult['verified']>> {
  page.setDefaultTimeout(config.stepTimeoutMs)
  progress('open_upload')
  await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: config.stepTimeoutMs })
  const upload = page.locator('input[type="file"][accept*="video/"]')
  await waitUntil(page, async () => await upload.count() === 1, '等待视频上传控件', config.stepTimeoutMs, config, signal)
  progress('upload')
  signal.throwIfAborted()
  await assertNoChallenge(page)
  await upload.setInputFiles(copy.video)
  await waitUntil(page, () => Promise.resolve(new URL(page.url()).pathname === '/creator-micro/content/post/video'), '等待发布表单跳转', config.stepTimeoutMs, config, signal)
  progress('wait_upload_complete')
  await waitUntil(page, async () => {
    if (await page.getByText(/^(视频)?(上传|转码|处理)失败/).isVisible()) throw new PublishingError('UPLOAD_FAILED', '页面显示上传或转码失败，请查看截图；未继续填写。')
    // A decoded CDN video, unlike a local blob preview, confirms the upload reached Douyin.
    return page.locator('video').evaluateAll(videos => videos.some(video => video instanceof HTMLVideoElement && video.readyState >= 2 && video.duration > 0 && /^https:\/\//.test(video.currentSrc)))
  }, '等待上传完成和服务端视频预览', config.uploadTimeoutMs, config, signal)
  progress('fill_copy')
  const title = page.getByPlaceholder('填写作品标题，为作品获得更多流量', { exact: true })
  // Douyin's Slate editor has no textbox role; data-placeholder disappears after the first character.
  const editor = page.locator('[contenteditable="true"][data-slate-editor="true"]')
  if (await title.count() !== 1 || await editor.count() !== 1) throw new PublishingError('PAGE_CHANGED', '未找到唯一的标题或简介控件。')
  await assertNoChallenge(page); signal.throwIfAborted()
  await title.fill(copy.title)
  await assertNoChallenge(page); signal.throwIfAborted()
  await editor.fill(copy.caption)
  await editor.press('End')
  await editor.press('Enter')
  for (const tag of copy.tags) {
    await assertNoChallenge(page); signal.throwIfAborted()
    await editor.pressSequentially(`#${tag}`)
    const suggestion = page.getByText(tag, { exact: true })
    await waitUntil(page, async () => await suggestion.count() === 1 && await suggestion.isVisible(), `等待话题“${tag}”`, config.stepTimeoutMs, config, signal)
    await click(page, suggestion, signal)
    const chip = editor.locator('[data-mention="#"]').filter({ hasText: `#${tag}` })
    await waitUntil(page, async () => await chip.count() === 1 && normalized(await chip.innerText()) === `#${tag}`, `验证话题“${tag}”`, config.stepTimeoutMs, config, signal)
    await editor.pressSequentially(' ')
  }
  await click(page, title, signal)
  progress('ai_cover')
  const recommendations = page.getByText('Ai智能推荐封面', { exact: true }).locator('..')
  const firstCover = recommendations.getByRole('img').first()
  await waitUntil(page, async () => await firstCover.count() === 1 && await firstCover.evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.src.startsWith('https://')),
    '等待第一张 AI 智能推荐封面', config.uploadTimeoutMs, config, signal)
  // The image's parent is the observed clickable card; its overlay intercepts image clicks.
  await click(page, firstCover.locator('..'), signal)
  const coverConfirmation = page.getByText('是否确认应用此封面？', { exact: true })
  await waitUntil(page, async () => await coverConfirmation.isVisible(), '等待应用封面确认', config.stepTimeoutMs, config, signal)
  await click(page, page.getByRole('button', { name: '确定', exact: true }), signal)
  for (const label of ['竖封面3:4', '横封面4:3']) {
    const cover = page.getByText(label, { exact: true }).locator('../..')
    await waitUntil(page, async () => await cover.getByText('编辑封面', { exact: true }).count() === 1
      && !await cover.getByText('生成中', { exact: true }).isVisible()
      && await cover.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)),
    `核对${label}已应用`, config.uploadTimeoutMs, config, signal)
  }
  progress('ai_declaration')
  await click(page, page.getByText('预览视频', { exact: true }), signal)
  const choose = page.getByText('请选择自主声明', { exact: true })
  if (!await choose.isVisible()) throw new PublishingError('AI_DECLARATION_MISSING', '未找到“自主声明”入口，不能跳过 AI 声明；请手动检查截图。')
  await click(page, choose, signal)
  const heading = page.getByText(declarationTitle, { exact: true })
  const ai = page.getByRole('radio', { name: declaration, exact: true })
  await waitUntil(page, async () => await heading.isVisible(), '等待自主声明弹窗', config.stepTimeoutMs, config, signal)
  if (!await ai.isVisible()) throw new PublishingError('AI_DECLARATION_MISSING', '自主声明弹窗里没有“内容由AI生成”选项。')
  // The site updates its preview but does not reflect selection on input.checked.
  await click(page, ai, signal)
  await click(page, page.getByRole('button', { name: '确定', exact: true }), signal)
  await waitUntil(page, async () => !await heading.isVisible(), '等待 AI 声明保存', config.stepTimeoutMs, config, signal)
  progress('verify')
  await waitUntil(page, async () => /作者声明：\s*内容由AI生成/.test(await page.locator('body').innerText()),
    '等待视频预览显示 AI 声明', config.stepTimeoutMs, config, signal)
  const body = await page.locator('body').innerText()
  const readTitle = await title.inputValue()
  const readCaption = normalized(await editor.innerText())
  const readTags = await editor.locator('[data-mention="#"]').allTextContents()
  const tags = readTags.map(text => normalized(text).replace(/^#/, ''))
  if (readTitle !== copy.title || readCaption.replace(/\s/gu, '') !== descriptionOf(copy).replace(/\s/gu, '') || JSON.stringify(tags) !== JSON.stringify(copy.tags)) throw new PublishingError('READBACK_FAILED', '标题、简介或话题回读不一致；未完成填表。')
  if (!/自主声明\s*内容由AI生成/.test(body) || !/作者声明：\s*内容由AI生成/.test(body)) throw new PublishingError('READBACK_FAILED', 'AI 声明尚未同时出现在设置和预览中。')
  signal.throwIfAborted(); await assertNoChallenge(page)
  // Presence is inspected only. This adapter never calls click or press on the publish control.
  if (!await page.getByRole('button', { name: '发布', exact: true }).isVisible()) throw new PublishingError('PAGE_CHANGED', '未找到最终发布按钮；请检查页面状态。')
  progress('awaiting_manual_publish')
  return { title: readTitle, caption: copy.caption, tags, aiDeclaration: declaration, uploadCompleted: true, cover: 'first-ai-recommended' }
}

/** Run one deterministic browser attempt and persist success or failure evidence.
 * @param input Copy fields, or null to open the login/upload page without uploading.
 * @param config Explicit browser paths and deadlines.
 * @param signal Cancels page work but leaves the browser open for the user.
 * @returns Evidence with an error state on failure; CLI callers must use a nonzero exit for errors.
 */
export async function runPublishing(input: unknown, config: BrowserConfig, signal: AbortSignal): Promise<PublishResult> {
  const attempt = join(config.stateRoot, 'runs', randomUUID())
  await mkdir(attempt, { recursive: true, mode: 0o700 })
  const report: PublishResult = { state: 'error', stage: 'validate', reportFile: join(attempt, 'result.json'), screenshots: [] }
  let browser: Browser | undefined
  let page: Page | undefined
  let unlock: (() => Promise<void>) | undefined
  try {
    const validated = input === null ? null : await validateCopy(input, signal)
    if (validated) report.sha256 = validated.sha256
    unlock = await lockBrowser(config.stateRoot)
    report.stage = 'browser'
    browser = await openBrowser(config, signal)
    const context = browser.contexts()[0]
    if (!context) throw new PublishingError('BROWSER_UNAVAILABLE', '专用浏览器没有可用配置上下文。')
    page = await context.newPage()
    await page.setViewportSize({ width: 1440, height: 1100 })
    await page.bringToFront()
    if (validated) {
      report.verified = await fillDouyin(page, validated.copy, config, signal, (stage) => { report.stage = stage })
      report.state = 'awaiting_manual_publish'
      const declarationField = page.getByText('自主声明', { exact: true })
      await declarationField.scrollIntoViewIfNeeded()
      const declarationShot = join(attempt, 'ai-declaration.png')
      await page.screenshot({ path: declarationShot, fullPage: true })
      report.screenshots.push(declarationShot)
      await page.getByPlaceholder('填写作品标题，为作品获得更多流量', { exact: true }).scrollIntoViewIfNeeded()
      await assertNoChallenge(page)
    } else {
      report.stage = 'login'
      await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: config.stepTimeoutMs })
      const upload = page.locator('input[type="file"][accept*="video/"]')
      await waitUntil(page, async () => await upload.count() === 1, '等待登录后的上传控件', config.stepTimeoutMs, config, signal)
      report.state = 'login_ready'
    }
  } catch (error) {
    report.state = 'error'
    report.error = { code: error instanceof PublishingError ? error.code : signal.aborted ? 'CANCELLED' : 'AUTOMATION_FAILED',
      message: error instanceof Error ? error.message.slice(0,1000) : '操作失败，请检查页面和本地日志。' }
  } finally {
    if (page && !page.isClosed()) {
      report.pageUrl = page.url()
      const screenshot = join(attempt, report.state === 'error' ? 'failed.png' : 'filled.png')
      try {
        await page.screenshot({ path: screenshot, fullPage: true, timeout: config.stepTimeoutMs })
        report.screenshots.push(screenshot)
      }
      catch (error) {
        report.state = 'error'
        report.error = { code: 'SCREENSHOT_FAILED', message: `截图失败；原步骤 ${report.stage}。${report.error?.message ?? ''} ${error instanceof Error ? error.message.slice(0,200) : ''}` }
      }
    }
    try { await writeFile(report.reportFile, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 }) }
    finally {
      try { if (browser) await browser.close() }
      finally { if (unlock) await unlock() }
    }
  }
  return report
}
