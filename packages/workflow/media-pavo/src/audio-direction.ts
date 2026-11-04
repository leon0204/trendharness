/** Shared production direction for native video speech across creative workflows. */

/** Keep speech and scene performance in the same generation request.
 * @param durationSeconds Saved final runtime; provider capabilities must be checked before dispatch.
 * @param model Configured video preference; omission delegates native-audio model selection.
 * @returns Reviewable direction, not evidence that the provider followed it.
 */
export function nativeAudioDirection(durationSeconds: number, model?: string): string {
  return [
    model ? `原生音画模型：优先使用 ${model}，先查当前账号的实际能力。` : '先查当前账号能力，选择支持原生中文语音的视频模型。',
    `将全片画面、动作、完整台词与声音表现写入同一次 ${durationSeconds} 秒视频请求，开启原生音频（generateAudio=true 或对应开关）。分镜是同一条视频内部的叙事节奏，不是逐镜独立生成任务。`,
    '人声随视频原生生成：出镜人物同步表演与口型；无出镜人物时使用自然画外解说，不额外添加主持人。使用短句、语气变化、自然呼吸与句间停顿，不按固定秒数机械朗读，不拉长字音或强行加速。',
    '不得另做 TTS 后混音，不调用 Seed Audio 或其他独立配音模型替换原生人声，不先生成静音片段再拼接独白。',
    '若所选模型不能同时满足整片时长、原生音频、参考素材或画质，先报告具体限制并建议缩短计划；不自动拆成多条独立配音视频，不静默换模型。',
    '保留原生人声和环境声。后期只可添加已选配乐、准确字幕或必要文字，不用 replace 音轨覆盖人声。交付需核对实际模型、音频开关、时长及音画对应关系，未经检查不宣称已同步。',
  ].join('\n')
}
