/** Fictional pilot and explicit series settings for deterministic planning tests. */
import type { DramaBrief, DramaSeries } from '../src/plan.ts'

/** Original cast and production limits; no external model calls are needed. */
export const series: DramaSeries = {
  title: '省点事小剧场', audience: '关注日常开销的上班族', promise: '每集一个完整生活笑点',
  cast: [
    { id: 'A', name: '噜噜', appearance: '黄色河马，头顶橙子，橙色短裤', personality: '爱尝试省钱办法', voice: '活泼自然' },
    { id: 'B', name: '噜妹', appearance: '黄色河马，花边帽，粉色连体衣', personality: '善于追问，也有小爱好', voice: '松弛清楚' },
  ],
  defaultDurationSeconds: 40, minDurationSeconds: 20, maxDurationSeconds: 60,
  maxShotSeconds: 15, maxSpeechCharsPerSecond: 5,
  videoModelPreference: 'seedance-2-0-fast', videoResolution: 'fhd',
}
/** Complete fictional episode; amounts belong to the invented story. */
export const brief: DramaBrief = {
  mode: 'fiction', topic: '购物凑单', title: '为了省20块，他多买了300块', angle: '算钱也要算需要',
  audiencePayoff: '认出自己凑单的经历', followReason: '想看这两个人下次如何省钱',
  caption: '这次凑单，你省到了吗？', commentQuestion: '你买过最没必要的凑单品是什么？',
  sources: [], facts: [], unknowns: [],
  shots: [
    { beat: 'hook', durationSeconds: 10, action: '噜噜抱着快递走进客厅', speaker: 'A', dialogue: '今年我终于战胜商家了！', factIndices: [] },
    { beat: 'conflict', durationSeconds: 10, action: '噜妹翻看订单，举起一件没用的商品', speaker: 'B', dialogue: '省了二十，怎么多买了三百？', factIndices: [] },
    { beat: 'turn', durationSeconds: 10, action: '噜噜沉默，把计算器推到一边', speaker: 'A', dialogue: '你算钱就算钱，别算我的快乐。', factIndices: [] },
    { beat: 'payoff', durationSeconds: 10, action: '门铃响了，噜妹藏起自己的凑单包裹，两人相视一笑', speaker: 'B', dialogue: '那我的快乐，也别算了。', factIndices: [] },
  ],
}
