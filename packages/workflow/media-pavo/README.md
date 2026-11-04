---
description: "Submit and recover Pavo canvas operations with explicit account environments and bounded local waits."
kind: "package-reference"
---

# @deepseek-ai/dsh-media-pavo

English | [中文](README.zh.md)

## Summary

Create a canvas, submit an existing production prompt, and resume its original operation. Image references are optional. Login stays in the Pavo CLI credential store; the calling workflow owns user review and durable task records.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the `media-pavo` entry from the [local profile bundle](../../../trendharness/profile-bundle/cordis.patch.yml) alongside a workflow consumer. The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-media-pavo) owns every CLI path, endpoint and wait limit. Plugin loading does not log in or generate media.

Consumers persist an operation identifier before submission and recover that identifier after an uncertain result. `identity` binds recovery to the environment and login endpoints; the workflow also checks the account. `destination` contains reviewable endpoints without credential paths. Marketing reuses the same provider class with its existing `pavo` configuration.

Workflows may attach retrieved HTTPS image URLs through `referenceUrls`, after any local `referenceFiles`. Remote images require `referenceDownload` with allowed HTTPS hostnames, a byte limit and a download deadline; null or omission disables them. Downloads reject redirects and unsupported image types, then CLI upload and inspection produce first-party permanent URLs before Agent submission. The caller owns image selection and attribution. Preparation failures return a failed receipt without starting generation; submitted operations with uncertain outcomes still require recovery.

`audioFiles` accepts optional local audio paths in the subprocess filesystem. They upload after all images and become typed audio prompt items. Audio inspection accepts `passed` or the CLI audio-specific `not_required`; failed or mismatched uploads return `PAVO_AUDIO_UPLOAD` before Agent dispatch. Image inspection still requires `passed`. `nativeAudioDirection` supplies shared native-speech instructions; it does not enforce or verify remote model choices.

`maxReferenceImages` is the transfer budget for local and remote images combined (ten when omitted); exceeding it returns `PAVO_REFERENCE_LIMIT` before any upload or Agent dispatch. The local news bundle raises this budget to forty. This is not a claim about the selected generation model’s input capacity; the external Agent must check that separately and must not silently omit references.

`resolveMediaReply` validates explicit choices against the current `canvas_feedback` single-choice card. Callers persist the returned reply before calling `reply`; it uses the outer event ID and the CLI-derived review operation ID. Recover that reply ID after interruption, never the preceding generation ID. The CLI `--operation-id` identifies an existing operation, not a new reply ID. Other review types remain unsupported and require handling in the original Pavo project.

A terminal Agent response preserves its text in `message`, including time-limit explanations. `continue` starts an explicitly requested new turn in the existing conversation without re-uploading references. Its caller must first establish a terminal previous turn and persist the new operation ID; uncertain new turns are recovered with `resume`, never resubmitted.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [provider](src/provider.ts) executes bounded argument-array subprocess calls and validates CLI envelopes. Multiple image references are uploaded in order and submitted in one input document. Temporary input documents and downloaded images are removed after waiting or failure. Consumers own cancellation and drain their operations before releasing this service; a local cancellation does not cancel the remote job.

</details>

<a id="model-experience"></a>
## Model Experience

### Workflow-owned requests

#### What the model sees

`ctx.pavoMedia` registers no model tools or prompt sections. The calling workflow supplies the external prompt and exposes provider receipts. Pavo chooses generation models; this transport sends no model binding.

#### Token effect

There is no direct main-model token contribution. The external request contains the supplied prompt and optional images.

#### KV Cache effect

This transport does not change the main-model prefix. External request caching belongs to Pavo and its selected models.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The provider does not own consent, persistence, cost limits, remote cancellation or output-quality verification. A completed receipt may contain unassembled clips.

<a id="dev-note"></a>
### Dev Note

None.
