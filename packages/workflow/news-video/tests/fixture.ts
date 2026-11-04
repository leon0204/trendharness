/** Source pages and a thirty-second news plan, independent of fictional characters. */
import { extractImages } from '../src/images.ts'
import type { NewsVideoBrief, NewsVideoSettings } from '../src/plan.ts'

/** Public report page used by the controlled web provider. */
export const page = 'https://example.com/news/new-computer'
/** Bounded HTML fixture with one actual page image. */
export const html = '<title>新电脑公告</title><article><img src="/media/computer.jpg" alt="新电脑官方产品图"></article>'
/** Retrieved candidates used to bind planning to discovered links. */
export const images = extractImages({ url: page, statusCode: 200, body: { kind: 'html', content: html }, truncated: false }, 6)
/** Deployment defaults captured into each plan. */
export const settings: NewsVideoSettings = { defaultDurationSeconds: 30, minDurationSeconds: 20,
  maxDurationSeconds: 60, maxSpeechCharsPerSecond: 5, videoResolution: 'fhd' }
/** One attributed report with continuous narration and relevant images. */
export const brief: NewsVideoBrief = {
  title: '新电脑发布', angle: '发布信息与尚待公布的细节', caption: '一分钟内了解新电脑',
  sources: [{ title: '官方公告', url: page, publishedDate: '2026-11-02', excerpt: '公司发布新电脑，价格尚未公布。' }],
  facts: [{ text: '公司发布了新电脑', sourceIndex: 0 }, { text: '价格尚未公布', sourceIndex: 0 }], unknowns: ['售价未公布'],
  segments: [
    { durationSeconds: 5, narration: '这家公司发布了新电脑。', imageId: images[0]!.id, imageUse: 'report-image', imageReason: '官方报道中的产品外观', motion: 'zoom', factIndices: [0] },
    { durationSeconds: 10, narration: '从官方公布的图片，可以看到这款产品的外观。', imageId: images[0]!.id, imageUse: 'report-image', imageReason: '展示已公布的外观', motion: 'pan', factIndices: [0] },
    { durationSeconds: 10, narration: '价格还没有公布，后续购买信息以官方公告为准。', imageId: images[0]!.id, imageUse: 'background', imageReason: '产品图作为解说背景', motion: 'hold', factIndices: [1] },
    { durationSeconds: 5, narration: '你最关心它的哪些细节？', imageId: images[0]!.id, imageUse: 'background', imageReason: '回到产品全貌', motion: 'hold', factIndices: [0] },
  ],
}

/** Five useful article images retained independently of the number of spoken beats. */
export const articleImages = extractImages({ url: page, statusCode: 200,
  body: { kind: 'html', content: `<article>${Array.from({ length: 5 }, (_, i) => `<img src="/media/view-${i}.jpg" alt="产品视图${i + 1}">`).join('')}</article>` }, truncated: false }, 24)
/** Configured presenter choreography used without remote media generation. */
export const directorSettings: NewsVideoSettings = { ...settings, defaultDurationSeconds: 15, minDurationSeconds: 10,
  maxDurationSeconds: 30, maxSpeechCharsPerSecond: 6, videoResolution: 'hd', videoModelPreference: 'seedance-2-0-mini',
  sceneCount: 3, requireCover: true, director: { presenterReferenceFile: '/configured/presenter.png',
    presenterDescription: '成年女生，黑框眼镜，白色高领上衣，办公室背景',
    posterEnterRatio: 2 / 15, posterFullRatio: 3 / 15, posterReturnRatio: 9 / 15, presenterFullRatio: 10 / 15,
    posterAreaRatio: 0.8, endingHoldSeconds: 1, coverHoldSeconds: 1.2, minImageHoldSeconds: 1.2, imagesPerCard: 2 } }
/** Conversational source-grounded hook, explanation and personal commentary. */
export const directorBrief: NewsVideoBrief = { ...brief, caption: '一款新电脑，哪些变化值得关注？',
  cover: { headline: '新电脑发布', visual: '官方产品图居中，清晰大标题，科技感卡片' },
  performance: { tone: '像跟朋友聊数码新品，开头好奇，解释时认真，结尾有自己的态度', endingReaction: '轻轻点头，保持自然笑意和眼神交流' },
  reportImages: articleImages.map(image => ({ imageId: image.id, reason: '原文不同产品视图，展示新电脑外观', factIndices: [0] })),
  segments: [
    { ...brief.segments[0]!, imageId: articleImages[0]!.id, durationSeconds: 5, narration: '这家公司又发新电脑了，你先看这个外观！', role: 'hook', delivery: '好奇地引入，重读“先看”，接着指向新闻图', visual: '完整产品海报飞入' },
    { ...brief.segments[1]!, imageId: articleImages[1]!.id, durationSeconds: 4, narration: '从这些官方图片，咱们先看看设计变化。', role: 'explanation', delivery: '承接上一句，语速自然，明确“官方图片”', visual: '依次穿插原文产品细节图' },
    { ...brief.segments[2]!, imageId: articleImages[2]!.id, durationSeconds: 6, narration: '不过啊，价格还没公布，值不值得买，先别急着下结论！', role: 'commentary', delivery: '“不过啊”自然承接，带一点笑意，语气克制', visual: '主播回场点评，图片卡保留在侧上方' },
  ] }
