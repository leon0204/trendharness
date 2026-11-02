---
description: Ordered image model configuration and execution.
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-vision

English | [中文](README.zh.md)

## Summary

Staged configuration pages for image analysis priorities, marketing media quality and generation confirmation in TrendHarness.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Open Plugins → Image models. Reorder named routes, edit provider/model IDs, enable entries and configure failure switching and per-model timeout. Save commits all edits atomically; leaving the page discards drafts. Restore defaults stages the deployment defaults and still requires Save.

Open Plugins → Marketing studio to choose whether external generation needs a preview and explicit confirmation. The active Pavo canvas Agent mode sends generation and export resolution goals; the external Agent selects image, video and audio models. Model defaults for other modes remain in a collapsed section and are unused in the active mode. Save persists defaults for new plans; existing plans and tasks retain their targets, and an open review retains its original policy. Export resolution cannot be lower than video generation resolution; the external Agent checks the goals and reports capability limits. The page appears only when the Host serves `marketing`.

<a id="understand-the-implementation"></a>
## Understand the implementation

The image settings page registers while the Host serves `llm-vision`. The shared configuration form fences writes with the revision at which editing began. Refused saves retain drafts and show an error. Read-only or saving states disable controls. Credentials are never read or edited by this page.

<a id="further-exploration"></a>
## Further Exploration

- [TrendHarness](../../../trendharness/SETUP.md)
- [LLM](../../llm/llm/README.md)

<a id="model-experience"></a>
## Model Experience

None, as this browser page only edits settings and the Host owns model-facing behavior.

#### KV Cache effect

None directly; the next image operation may select a different adapter.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Provider/model IDs must already be supported by configured backend adapters. The page does not provision new credentials or test model quality. English and Chinese field copy is available; other locales currently use English field copy.

<a id="dev-note"></a>
### Dev Note

None.
