---
description: "Select marketing scenes and recover persisted canvas generation tasks."
kind: "package-reference"
---

# @deepseek-ai/dsh-marketing

English | [中文](README.zh.md)

## Summary

Upload a product image and ask for a promotional video. The assistant selects creative defaults, prepares a production plan, and sends approved inputs to Pavo canvas generation. Plans retain source-labelled facts, unknown conditions, adult characters and reusable image references. Media operations survive restarts and recover without another paid submission. Provider assets still require editing and visual review.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The [local profile bundle](../../../trendharness/profile-bundle/cordis.patch.yml) mounts the plugin with explicit timing, upload and Pavo settings. Pavo authentication remains in its CLI credential store. The configured subprocess and filesystem must share the host attachment filesystem. The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-marketing) owns accepted fields.

Use the conversation upload control and request a promotional video; a script, recipe selection and technical parameters are not required. The backend accepts only an image already attached to that conversation or an authorized image path. It creates a Pavo project when no canvas is supplied. Tool results contain the saved operation identity, provider state, available assets and the project link when the CLI supplies it. The input schema rejects confirmed=true; screenshot information stays unconfirmed; the plan validator does not verify commercial facts or natural-language claims.

`marketing_catalog` exposes versioned opening and highlight entries. The assistant selects suitable entries and a concept from the image unless the user supplies preferences. The catalog also returns deployment timing and speech limits. Scene, cast, opening and highlight choices are optional adjustments through chat; the question card is used when the user asks to choose or a missing input prevents the requested result. Missing offer dates or recipes are recorded and omitted from claims rather than forcing a questionnaire. With no cast preference, the assistant chooses a product-focused plan without named actors. Chat presents a concise concept and the saved quality summary; the native generation review retains the complete timeline and provider inputs. There is no separate gallery. Supplying `creative` to `marketing_plan` creates a version-2 plan: chosen entries are copied into it, source generation clips and edited source ranges are separate, and a single continuous narration has its own subtitle timing. For directed plans without an explicit total, the backend calculates duration from the edited shots. Explicit totals must match; failures report the actual and requested totals. Narration failures identify the segment and allowed character count for repair. The backend rejects unknown catalog ids, duplicate entries, invalid source ranges, unused clips, overlapping narration, excessive speaking speed and incomplete edit coverage. Old briefs still create version-1 plans; existing plans remain readable and their ids are unchanged. New plans require a reader supporting their version. Video decoding and transcription are not exposed by this plugin; reference observations must be supplied as text.

Planning defaults target the configured final duration, a vertical product-focused video and continuous narration. The catalog explains these defaults, and plan results and review show final duration separately from total source footage. Production instructions combine the saved scene designs and verbatim speech in one native-audio video request and require checking the exported duration. Source ranges remain plan metadata, not separate silent-clip or TTS jobs. These instructions do not perform local editing or verify provider output.

The required `quality` config supplies resolution goals and a video preference. New Pavo canvas Agent plans freeze `quality.videoModel` as `preferredVideoModel` alongside `modelSelection: agent`; catalog results and summaries expose that preference, while tool overrides cannot replace it. The external Agent checks native-audio capabilities and parameters; an unsupported single-request duration requires reporting the limit, without silently splitting narration or switching models. Image model codes remain exclusive to explicit generation. Preview and first submission of historical plans do not inject current preferences or rewrite records. The CLI adapter checks the account but sends no `--model` or model input items. Explicit generation retains model codes and exact tier instructions. Existing jobs recover their original operation without resubmission. Historical plans without quality must be prepared again before first generation. Requested targets are not evidence of actual media dimensions; external execution and final output still require verification.

A request for a specific named character without a usable reference requires an identity choice through the existing question card. Character photos are uploaded through the conversation composer and bound to named actors with `identityMode=reference` and `referenceAttachmentId`; fictional appearances require an explicit choice for named actors. The backend checks conversation ownership and role bindings before dispatch. A host-only Session projection retains one metadata record per distinct uploaded image after model-context compaction; image bytes stay in attachment storage. Its state grows with uploaded images, never with text turns, and replay performs no uploads or generation. Multiple images are uploaded through Pavo CLI, inspected, and passed in one ordered Agent input. Missing or rejected images stop generation. Existing plans without identity fields remain readable without rewriting their ids. Cartoon and mascot references use `kind=character`; plans retain their original design and mark human age as not applicable.

The optional `pavo.projectWebUrl` selects a verified project-page origin while `pavo.webUrl` remains the CLI login origin. New receipts use this origin; saved receipts retain their original project links after environment changes. Changing the display origin does not switch credentials, API environment or existing operations. `pavo.environment` accepts `test`, `testcn`, and `dev`; `testcn` requires a CLI build that supports the separate CN credential profile. Optional `pavo.home` isolates CLI credentials and operation records for endpoint sets sharing the same CLI environment name.

`requireConfirmation` controls pre-generation review and is enabled in the local profile. `marketing_media preview` returns the exact production prompt, plan, ordered image bindings and target URLs without provider calls. `generate` opens a native review card when confirmation is enabled; only an explicit approval with no additional feedback proceeds. Decline, dismissal, cancellation or a superseded plan stops before provider preflight, uploads or project creation. The decision applies to that immutable plan and input set only; the policy is captured when the call starts, so changing the switch never approves an open review. Turning the switch off allows an otherwise authorized generation request to run directly. Completed tool results retain the reviewed inputs. Model, audio and composition settings remain delegated to the external Pavo Agent, not fixed by this preview.

Each resolved plan has a content-derived id. The journal keys plans and jobs by conversation and plan. Repeated generation returns the original job and its exact plan id. Preparing a revision selects that plan durably; an unsent older plan is rejected before contacting the provider. Previously submitted operations remain queryable and recoverable. Recovery requires the original provider environment and account. Provider failures retain their error code and message. Unknown outcomes retain their operation identity and partial outputs; local cancellation does not cancel a remote task. A storage failure propagates rather than reporting a safely saved result. Project creation precedes paid dispatch reservation; an uncertain creation requires inspecting the provider project list.

This profile is a marketing assistant: top-level Agents receive the configured tool allowlist and a focused production prompt. Image-analysis child sessions retain their own restricted prompts. News ingestion and general coding tools are not exposed by this marketing profile. Settings affect Agents created after plugin activation; active scopes keep their installed restrictions until disposed.

`marketing_media subtitles` resolves the saved narration and calls the optional [media postprocessing plugin](../media-postprocess/README.md). It needs no product image and makes no Pavo request. If the receipt contains several videos, it returns their URLs for selection; the chosen URL must belong to the saved operation. Results provide a locally rendered MP4, editable subtitles and a processing manifest. The original video and saved plan remain unchanged. Timing comes from the plan and is not automatically aligned to speech.

Optional `resolutionCeiling` and `maxDurationSeconds` bound new plans and first submissions. Defaults above the resolution ceiling resolve down to the ceiling; explicit overrides above it fail. Unsubmitted historical plans above either limit must be prepared again, while existing jobs can resume. The local profile uses HD and 30 seconds.

The local bundle defaults to 15 seconds and prefers `seedance-2-0-mini` with native audio. All scenes and speech are generated together, including product-only off-screen narration. If one request cannot meet duration or quality targets, the Agent must report the limitation and propose a shorter plan instead of switching to separate TTS or silently splitting clips.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [plan resolver](src/plan.ts) expands scene recipes and optional directed timelines into reference requirements and timed shots. The [creative catalog](src/creative.ts) owns opening and highlight entries. The [runtime](src/runtime.ts) persists immutable plans and a dispatch reservation through the storage domain before calling the [shared Pavo provider](../media-pavo/README.md). Subprocess output is bounded and validated; commands use argument arrays without a shell. Uploaded image bytes are materialized in an owned temporary directory and removed after the local CLI wait. The runtime drains active waits before closing storage.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Image analysis](../../llm/llm-vision/README.md)
- [Storage domains](../../storage/storage-domain/README.md)
- [Media integration](../../../trendharness/PAVO-PLAN.md)

<a id="model-experience"></a>
## Model Experience

### Marketing tools and production prompt

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#marketing_templates) describes recipe discovery; its adjacent entries describe plan preparation and media operations. The top-level Agent receives a complete marketing workflow prompt instead of the general coding persona. Tool output includes full plans or bounded provider receipts. The Pavo Agent receives Chinese production instructions and separate image attachments, with independent model context. The instructions retain the saved scene, cast bindings, facts and uncertainties, clip continuity, edit ranges and verbatim narration; internal plan JSON, ids and catalog versions are omitted. Plans and review details retain structured data. Preview and submission use the same renderer; previously submitted jobs retain their original prompt during recovery. Exact prompt text is owned by the [plugin](src/index.ts) and [production renderer](src/plan.ts).

#### Token effect

Catalog and plan results append text proportional to selected techniques, source clips, edited shots, narration, supplied facts and character attachment identifiers. Media results append provider state, review payloads and output URLs. The Pavo prompt is a separate external request. No credentials enter these results.

#### KV Cache effect

The focused prompt and allowed tool schemas form a stable prefix for an Agent. New tool results append context. Changing configuration or recipes can invalidate prefix reuse in newly created Agents. External Pavo model caching is provider-owned.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Openings, highlights and recipes are selected automatically or adjusted in conversation; there is no separate gallery, catalog editor or timeline editor. Catalog entries are built-in data, not separately loaded Skills.
- The adapter uses canvas Agent mode. Reference reuse, actor consistency, continuous audio and edit execution are instructions to that Agent, not a locally enforced media dependency scheduler.
- Review answers are entered in the linked Pavo project before recovery. This plugin does not approve reviews, cancel remote jobs or assemble source clips. Subtitle rendering of an existing video requires the separate media postprocessing plugin. `finalVideoAssembled: null` means assembly has not been verified locally; provider outputs may include a composed video. `qualityReviewed: false` is independent of provider completion.
- A plan permits one generation attempt. A revised plan creates a new identity; identical plans are not automatically regenerated. There is no multi-tenant credential isolation or hard provider cost budget.

<a id="dev-note"></a>
### Dev Note

None.
