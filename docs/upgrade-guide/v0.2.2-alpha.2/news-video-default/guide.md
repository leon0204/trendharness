---
kind: upgrade-guide
description: "The TrendHarness local bundle opens source-image news editing instead of the recurring-character drama workflow."
---

# News video default

English | [中文](guide.zh.md)

## Change

The local TrendHarness bundle enables `news-video` and disables `news-drama`. New conversations create news explainers from report images, continuous narration and subtitles, with three spoken beats and a 30-second maximum. The local director recipe uses a configured fixed presenter, cover entrance, original article-image cards, personal commentary and a reserved natural ending. Video and reference image targets are capped at HD in the local bundle. The optional local BGM library retains multiple tracks and a default for new plans; existing plans keep their captured choice. Existing drama plans and media records remain in their original storage domain; the news workflow does not reinterpret them.

Marketing, news and drama expose separate live plan-confirmation switches on the Plugins page. The local bundle defaults all three to off. Existing profile overrides retain their values. News creation drafts request production using the selected review policy; preview-only requests still stop before submission. Explicit retries of rejected news operations use the same switch; uncertain operations remain non-retryable.

## Migration

The local marketing, news and drama defaults prefer `seedance-2-0-mini`, HD and a 15-second native-audio video. Longer plans remain valid up to the configured maximum, but the external Agent must report unsupported single-request durations instead of switching to TTS or separately voiced clips. New news plans use V2 to capture director settings, the presenter image digest, performance directions and all selected report images. V1 plans remain readable; existing jobs keep their saved prompt. Readers that only accept V1 cannot open V2 plans. News plans may capture `settings.videoModelPreference`; older plans without it delegate native-audio model selection. Downgrading to a reader that rejects this optional field is unsupported. Selected news BGM uploads with the images for external mixing; local mixing is only a fallback for a confirmed music-free output. Existing submitted operations retain their original prompt and must be resumed, not resubmitted.

1. Set `TREND_NEWS_PRESENTER` to an absolute local JPEG/PNG path, or place the portrait at `.local/assets/news-presenter.jpg`. Alternatively remove `settings.director` in the `news-video` configuration to retain source-image narration. Private portraits are not included in the repository. Restart the local profile and open a new conversation from Today’s news. Verify `news_video_catalog` reports the news settings before planning.
2. To resume a drama project, set `news-video.disabled: true` and `news-drama.disabled: false` in the profile patch, then reopen its conversation. Enable only one complete editorial persona at a time.
3. News preview must show actual image links, all selected report-image cards, spoken performance directions, transitions and a speech-free ending. Required effects are not automatic output verification. `maxReferenceImages` in `media-pavo` controls the combined image transfer budget, not model capacity. Preview does not submit media generation; the configured review still applies.
