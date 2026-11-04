/** Controlled browser pages exercise observed fields and stop-before-publish behavior without Douyin requests. */
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { expect, it, onTestFinished } from 'vitest'
import { assertNoChallenge, fillDouyin } from '../src/douyin.ts'

const executablePath = process.env.TREND_PUBLISH_CHROMIUM ?? join(homedir(), 'Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
const available = await access(executablePath).then(() => true, () => false)
const image = 'https://creator.douyin.com/cover.png'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')

function form(withAi: boolean): string {
  return `<input placeholder="填写作品标题，为作品获得更多流量"><div contenteditable="true" data-slate-editor="true" style="min-height:30px"></div><div id="suggestion"></div>
  <div><span>Ai智能推荐封面</span><div style="width:120px;height:160px" onclick="coverDialog.hidden=false"><img style="width:120px;height:160px" src="${image}"></div></div>
  <div id="coverDialog" hidden><p>是否确认应用此封面？</p><button onclick="applyCover()">确定</button></div>
  <div id="covers"></div><span onclick="videoPreview.hidden=false">预览视频</span>
  <div>自主声明 <span id="selected" onclick="aiDialog.hidden=false">请选择自主声明</span></div>
  <div id="aiDialog" hidden><p>对作品内容添加声明</p>${withAi ? '<label><input type="radio" name="ai" onclick="window.ai=true">内容由AI生成</label>' : ''}<button onclick="applyAi()">确定</button></div>
  <div id="videoPreview"><video></video><div id="declaration"></div></div>
  <button onclick="window.publishCount++">发布</button>
  <script>
    window.publishCount=0; window.ai=false;
    const v=document.querySelector('video'); Object.defineProperties(v,{readyState:{value:4},duration:{value:15},currentSrc:{value:'https://fixture.example/video.mp4'}});
    const editor=document.querySelector('[contenteditable]'); const knownTags=[];
    editor.addEventListener('input',()=>{const match=editor.innerText.match(/#([^\\s#]+)$/); suggestion.replaceChildren(); if(!match)return; const tag=match[1];const option=document.createElement('span');option.textContent=tag;option.onclick=()=>{
      const prefix=editor.innerText.split('#')[0].trim(); knownTags.push(tag); editor.replaceChildren(document.createTextNode(prefix),document.createElement('br'));
      for(const name of knownTags){const chip=document.createElement('span');chip.dataset.mention='#';chip.contentEditable='false';chip.textContent='#'+name;editor.append(chip,document.createTextNode(' '))}
      const selection=window.getSelection();const range=document.createRange();range.selectNodeContents(editor);range.collapse(false);selection.removeAllRanges();selection.addRange(range);suggestion.replaceChildren();editor.focus();
    };suggestion.append(option)});
    function applyCover(){coverDialog.hidden=true;videoPreview.hidden=true;covers.innerHTML=['竖封面3:4','横封面4:3'].map(s=>'<div><img src="${image}"><span>编辑封面</span><div><span>'+s+'</span></div></div>').join('')}
    function applyAi(){if(window.ai){selected.textContent='内容由AI生成';declaration.textContent='作者声明：内容由AI生成'}aiDialog.hidden=true}
  </script>`
}

async function fixture(withAi = true) {
  const root = await mkdtemp(join(tmpdir(), 'publishing-browser-'))
  const browser = await chromium.launch({ executablePath, headless: true })
  onTestFinished(async () => { await browser.close(); await rm(root, { recursive: true, force: true }) })
  const page = await browser.newPage()
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('cover.png')) return route.fulfill({ contentType: 'image/png', body: png })
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: path.endsWith('/upload')
      ? '<input type="file" accept="video/mp4" onchange="location.href=\'/creator-micro/content/post/video?enter_from=publish_page\'">' : form(withAi) })
  })
  const video = join(root, 'test.mp4'); await writeFile(video, 'upload fixture')
  const config = { stateRoot: root, executablePath, launchTimeoutMs: 1000, stepTimeoutMs: 2000, uploadTimeoutMs: 2000, pollIntervalMs: 100 }
  return { page, config, copy: { video, title: '科技标题', caption: '消息来源：测试报道。', tags: ['科技资讯', '光通信'] } }
}

it.skipIf(!available)('uploads, selects real topics and AI cover, verifies the declaration, and never clicks Publish', async () => {
  const { page, config, copy } = await fixture()
  const stages: string[] = []
  const result = await fillDouyin(page, copy, config, new AbortController().signal, stage => stages.push(stage))
  expect(result).toMatchObject({ title: copy.title, tags: copy.tags, aiDeclaration: '内容由AI生成', cover: 'first-ai-recommended' })
  expect(stages.at(-1)).toBe('awaiting_manual_publish')
  expect(await page.evaluate('window.publishCount')).toBe(0)
})

it.skipIf(!available)('stops if the AI declaration option is absent', async () => {
  const { page, config, copy } = await fixture(false)
  await expect(fillDouyin(page, copy, config, new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'AI_DECLARATION_MISSING' })
  expect(await page.evaluate('window.publishCount')).toBe(0)
})

it.skipIf(!available)('stops on login and visible verification without clicking through', async () => {
  const { page } = await fixture()
  await page.setContent('<p>扫码登录</p>')
  await expect(assertNoChallenge(page)).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' })
  await page.setContent('<p>请完成安全验证</p>')
  await expect(assertNoChallenge(page)).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' })
  await page.setContent('<p>封面诊断失败</p>')
  await expect(assertNoChallenge(page)).rejects.toMatchObject({ code: 'PAGE_REPORTED_ERROR' })
})
