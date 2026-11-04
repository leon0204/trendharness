/** Deterministic Douyin form CLI; never calls a model or finalizes publication. */
import { parseArgs } from 'node:util'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { runPublishing } from '@deepseek-ai/dsh-publishing/src/douyin.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stop = new AbortController()
process.once('SIGINT', () => stop.abort(new Error('用户取消')))
process.once('SIGTERM', () => stop.abort(new Error('脚本被终止')))
try {
  const { values } = parseArgs({ options: {
    video: { type: 'string' }, title: { type: 'string' }, caption: { type: 'string' },
    tags: { type: 'string' },
    login: { type: 'boolean' }, help: { type: 'boolean' }, config: { type: 'string' },
  }, strict: true, allowPositionals: false })
  if (values.help) {
    console.log('node --import tsx/esm trendharness/douyin-publish.ts --video /absolute/video.mp4 --title 标题 --caption 文案 --tags 科技资讯,光通信\n--login 只打开专用登录/上传页；--config 指定配置 JSON。脚本永不点击发布。')
  } else {
    const input = values.login ? null : { video: values.video, title: values.title, caption: values.caption,
      tags: values.tags?.split(',').map(tag => tag.trim()) }
    if (values.login && [values.video, values.title, values.caption, values.tags].some(v => v !== undefined)) throw new Error('--login 不能与视频或文案参数同时使用。')
    if (!values.login && [values.video, values.title, values.caption, values.tags].some(v => !v?.trim())) throw new Error('缺少参数：--video、--title、--caption、--tags 均必传。')
    const settings = z.object({ chromiumExecutable: z.string().min(1), launchTimeoutMs: z.number().int().positive(),
      stepTimeoutMs: z.number().int().positive(), uploadTimeoutMs: z.number().int().positive(), pollIntervalMs: z.number().int().positive() }).strict()
      .parse(JSON.parse(await readFile(values.config ?? joinConfig(), 'utf8')))
    const executablePath = process.env.TREND_PUBLISH_CHROMIUM ?? settings.chromiumExecutable.replace(/^~(?=\/)/, homedir())
    const result = await runPublishing(input, { ...settings, executablePath, stateRoot: resolve(root, '.local/douyin-publish') }, stop.signal)
    console.log(JSON.stringify(result, null, 2))
    if (result.state === 'error') process.exitCode = 1
  }
} catch (error) {
  console.error(JSON.stringify({ state: 'error', error: error instanceof Error ? error.message : String(error) }))
  process.exitCode = 1
}

function joinConfig(): string { return resolve(root, 'trendharness/publishing.config.json') }
