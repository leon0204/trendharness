---
description: Ordered image model configuration and execution.
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-vision

English | [中文](README.zh.md)

## Summary

Ordered image analysis using existing adapters and durable Agent sessions. Credentials remain owned by the adapters.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount through the TrendHarness profile patch. `routes` lists unique named provider/model selections with `enabled` and optional `reasoningEffort`. At least one route must be enabled. `fallback`, `timeoutMs`, `maxTokens`, and `retryableCodes` are required deployment settings. The image settings page edits priority, enabled states, model names, fallback and timeout. Accepted settings affect the next image operation.

<a id="understand-the-implementation"></a>
## Understand the implementation

Each operation captures its settings once. Enabled routes run sequentially in isolated tool-free sessions; image input, instructions, responses and failures use ordinary session events. An attempt is disposed before the next starts. Only configured failure codes permit fallback. Caller cancellation, invalid credentials and unsupported image models stop dependent work. The result reports the serving model and attempt history. The `analyze_image` consumer accepts an authorized local image or an image attachment already present in the calling session. Attachment IDs accept the complete sha256: form or its displayed digest; both resolve only against images in that session.

<a id="further-exploration"></a>
## Further Exploration

- [TrendHarness](../../../trendharness/SETUP.md)
- [LLM](../../llm/llm/README.md)

<a id="model-experience"></a>
## Model Experience

### Image analysis

#### What the model sees

The parent sees an `analyze_image` tool and routing instructions. The image reader receives one image, the user extraction instruction and a complete factual-extraction system prompt, with no tools. Tool output includes extracted text, uncertainty, selected provider/model and attempt metadata. The parent chat adapter may still receive the originally uploaded image; this service routes the dedicated analysis call.

#### Token effect

Each operation adds one image and extraction instructions; results add text proportional to the model response.

#### KV Cache effect

Each analysis starts a new conversation. Provider caching is independent; changing routes may reduce cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Image quality and factual accuracy are not guaranteed by transport success. No automatic cross-model fact voting, OCR-only fallback, audio/video ingestion or media generation is included. Uploaded images must already be in the calling conversation; local files must use JPEG, PNG, WebP or GIF extensions.

<a id="dev-note"></a>
### Dev Note

None.
