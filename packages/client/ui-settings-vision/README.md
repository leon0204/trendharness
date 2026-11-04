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

Open Plugins → Marketing studio to review the configured planning defaults, edit the video model preference and resolution goals, and choose whether generation needs confirmation. Pavo canvas Agent receives the preference and checks capabilities before deciding actual models, clip splitting and parameters; instructions require explaining substitutions or unmet goals. The image model code for explicit generation remains in a collapsed section. Saved quality applies to new plans; existing plans and tasks retain their saved targets. Export resolution cannot be lower than generation resolution. The page appears only when the Host serves `marketing`.

When marketing declares `resolutionCeiling`, the quality selectors expose only allowed tiers and reject higher drafts. The displayed targets apply to new plans; submitted jobs retain their original media.

Open Plugins → News video or Short-drama studio for the same per-workflow “Confirm the plan before generation” switch. Each card appears when its workflow is served. Saved review changes apply to the next submission, including an existing unsubmitted plan, without restarting or remounting the workflow. Off proceeds directly for generation requests; explicit plan-only requests still stop at preview. Open review cards still require an answer. News retries use this preference too. Settings are persisted by the Host in the writable profile patch.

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
