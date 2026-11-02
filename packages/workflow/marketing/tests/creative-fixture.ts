/** Synthetic product concept with narration crossing the first edit boundary. */
import type { MarketingBrief } from '../src/plan.ts'
import type { ExplicitQuality } from '../src/quality.ts'

/** Explicit fixture quality shared by plan and provider checks. */
export const quality: ExplicitQuality = { videoModel: 'seedance-2-0', videoResolution: 'fhd', imageModel: 'nano2', imageResolution: 'hd', exportResolution: 'fhd' }

/** Directed fixture uses two source clips for four edited shots. */
export const directedBrief: MarketingBrief = {
  template: 'product-showcase', product: '暖饮', durationSeconds: 12,
  facts: [{ text: '截图显示暖饮', source: '测试海报', confirmed: false }], unknowns: ['配方和现价'],
  creative: {
    hook: 'process-reveal', highlights: ['appetite-closeup', 'packaging'],
    concept: '从杯中奶液转到完整包装。', referenceNotes: '参考只提供运镜，不提供配方。',
    narration: [{ startSeconds: 0, endSeconds: 7, text: '先看看杯中的细节，再看看完整包装。' }, { startSeconds: 8, endSeconds: 12, text: '具体信息以商品页为准。' }],
    clips: [
      { id: 'cup', durationSeconds: 6, prompt: '同一杯暖饮的液面特写', continuityIn: '杯在桌上', continuityOut: '右手伸向杯子' },
      { id: 'hold', durationSeconds: 6, prompt: '右手端起同一只杯子', continuityIn: '右手握住杯子', continuityOut: '杯子稳定停留' },
    ],
    edits: [
      { title: '液面', durationSeconds: 2, action: '靠近液面', clipId: 'cup', sourceStartSeconds: 0 },
      { title: '杯身', durationSeconds: 4, action: '从液面退回杯身', clipId: 'cup', sourceStartSeconds: 2 },
      { title: '端杯', durationSeconds: 3, action: '右手端起', clipId: 'hold', sourceStartSeconds: 0 },
      { title: '定格', durationSeconds: 3, action: '稳定展示', clipId: 'hold', sourceStartSeconds: 3 },
    ],
    continuity: ['杯型、图案、液面高度保持一致'],
    sound: { voice: '自然女声旁白', ambience: '轻微杯子接触声', music: '低音量轻音乐' },
  },
}
