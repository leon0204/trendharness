---
description: "Render reusable video subtitles from supplied caption timelines."
kind: "package-reference"
---

# @deepseek-ai/dsh-media-postprocess

English | [中文](README.zh.md)

## Summary

An optional local video postprocessing plugin. `video_subtitles` burns timed captions into a new MP4 and returns editable SRT/ASS files plus a manifest. `ctx.mediaPostprocess.render` supplies the same operation to business plugins without depending on marketing or Pavo.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Mount the plugin with `tools`, `fs`, `subprocess`, and `workingDirectory`. Install FFmpeg with libass/libx264, ffprobe, and a font covering the caption language. The filesystem and subprocess provider must share the host output directory. The [local profile](../../../trendharness/profile-bundle/cordis.patch.yml) supplies an explicit deployment configuration; its PingFang SC font targets macOS. Linux deployments can configure an installed Noto Sans CJK SC font.

Configure the output root, executable paths, exact HTTPS download hosts, input byte/duration limits, processing deadline, subprocess output budget, font family, relative font size, bottom safe area, line/page limits, CRF and encoding preset. Downloads reject redirects and do not forward Pavo credentials. Local source paths resolve through the conversation filesystem. Processing uses argument arrays without a shell and disables network protocols inside FFmpeg.

Supply exactly one authorized video file or URL and ordered captions containing `startSeconds`, `endSeconds` and `text`. Optional `offset_seconds` delays captions when positive and advances them when negative. Intervals must fit the actual video duration without overlap. The renderer preserves supplied gaps; long intervals use proportionally timed pages, not inferred word timing. ASS text cannot inject style overrides.

Successful calls return video, SRT, ASS and manifest paths. Use `present` for downloadable deliverables. Outputs live under a conversation-specific directory and remain after restart. The manifest records source content hash, original captions, offset, rendered pages, styling, encoding and measured media properties. The source video is never overwritten. Rendering preserves source dimensions and copies its audio track; output validation checks dimensions, audio presence and duration. Invalid input, cancellation, missing codecs or failed verification remove unpublished files. Retrying starts only another local subtitle render, never video generation.

Enable the optional `music` configuration with `storageDomain` to mount `ctx.mediaMusic` and `media_music`. Import bounded audio bytes, preview normalized audio, and choose a persistent default per workflow. Music files live in `outputRoot/music-library`; metadata and defaults use the `media_music` storage domain. New plans copy the choice so later default changes cannot alter reviewed plans. Uploads validate canonical base64 by decoding and re-encoding within the configured byte budget, including multi-megabyte audio. Imports validate audio and duration with ffprobe, normalize loudness and deduplicate original file hashes. Library capacity, byte/duration limits, default gain and fades are configurable.

`mixMusic` copies the original video packets, retains its narration, loops or trims the selected track, applies fades and lowers music during speech. It verifies output dimensions, audio presence and duration before publication. Its manifest retains the music selection. Supply a video without existing music: this operation cannot separate or remove an embedded soundtrack. Preview bytes and audio file contents never enter the model context; tools return track metadata and local results.

`musicFile` resolves a frozen track identity and exports its normalized audio as MP3 for provider attachment upload. It rejects missing files before generation; host paths never enter model output. Existing M4A previews and local mixing use the retained library source.

`mediaPostprocess.inspect` copies an authorized video, probes its metadata, decodes the entire file and retains evenly spaced JPEG samples, a SHA-256 digest and a JSON manifest. Callers supply `frameCount` and `frameMaxWidth`; existing download limits and subprocess deadlines apply. It never edits the source or infers speech alignment, subtitle accuracy or visual quality. The news workflow consumes this evidence through logged vision reads. Cancellation removes unpublished evidence; completed evidence is conversation-owned.

<a id="understand-the-implementation"></a>

## Understand the implementation

The [runtime](src/runtime.ts) owns bounded downloads, subprocess cancellation, output validation and atomic publication. [Subtitle formatting](src/subtitles.ts) owns supplied-timeline validation and SRT/ASS generation. Disposal aborts and drains active renders. The independent tool and marketing adapter are consumers of the same service. Marketing resolves exact saved narration and asks for a video choice when its receipt contains several videos.

## Model Experience

### Subtitle tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#video_subtitles) owns the callable schema. Results contain output paths, measured video dimensions/duration, audio presence, `timing: provided-timeline` and `audioSyncVerified: false`. No model prompt is injected by this plugin.

#### Token effect

Tool arguments append the supplied caption text and timestamps. Results add bounded paths and media metadata; video bytes never enter model context.

#### KV Cache effect

The tool schema is a stable request prefix. Calls and results append context. Enabling, disabling or changing the tool schema can invalidate prefix reuse; rendering itself does not replace earlier messages.

## Known Limitations and Deferred Work

- Supplied timing is not checked against speech. This plugin does not transcribe audio, perform forced alignment, or claim lip-sync verification.
- One fixed white/outlined style uses configurable font size and position; there is no timeline editor or word highlighting.
- Rendering does not upscale source footage. Audio must be compatible with the MP4 output container; unsupported audio fails without silently removing it.
- Completed output retention is filesystem-owned. There is no automatic cleanup, cross-conversation lookup, remote worker, or in-flight restart recovery. Repeat requests create separate local output versions.

### Dev Note

None.
