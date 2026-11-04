---
kind: package-reference
description: "Browse retained news and edit source settings in the shared browser application."
---

# @deepseek-ai/dsh-client-ui-news

English | [中文](README.zh.md)

## Summary

The Today’s news sidebar page shows collected articles, source health and editable source settings. It consumes the [news collector](../../workflow/news-collector/README.md) through typed Remote calls and framework resources.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Open Today’s news, collect sources, then filter by publication day, first collection day, source, category or title text. Article cards and detail dialogs display a source image when one exists and mark a person's own post. A failed image load removes the image and leaves the text. Detail dialogs display the original article text with its saved images at their original positions, plus the original link. Until the original has been read, and when it cannot be read, they show the text saved during collection; a failed image offers a retry and a link to the image without hiding the text. Create from this opens an editable conversation draft with the article identity and source URL; it does not send the prompt or generate media.

Source settings support up to 20 unique HTTPS addresses, source types, optional speakers, category labels, enabled switches and a 5–1,440-minute collection interval. Failed saves retain the draft. Conflicting edits require reopening settings. The page reports failures in place and preserves the last readable news during subscription failures.

Open BGM library to retain multiple tracks, add files in batches, search names, preview audio and set the default for new news plans. Identical file contents occupy one library entry even when filenames differ. Batch progress and per-file failures remain visible; a failed import does not discard successful imports. The picker also supports disabling music and changing its level. It uses the optional media-postprocess music service; saved plans keep their captured choice. Files and defaults remain local to the Harness installation.

The creation draft follows the catalog’s configured director recipe, including presenter selection, conversational commentary, all relevant article images and transitions. It does not hardcode a presenter ban. The workflow owns concrete timing and reference attachment validation.

<a id="understand-the-implementation"></a>
## Understand the implementation

The main panel and sidebar entry use existing layout slots. Resource subscriptions own news updates and cancellation. The Host retains all article and settings data; browser-local state contains only filters, the selected article and an editor draft. Source markup is rendered as plain text, and original links open separately. Images load directly from the source address without a referrer.

<a id="model-experience"></a>
## Model Experience

### Creation drafts

#### What the model sees

The page itself sends no model requests. Create from this prepares a localized prompt asking to plan and generate a video using the workflow’s configured confirmation policy, `news_read` on the selected article and actual publication dates. The user sends the draft through the ordinary conversation flow; the resulting message and tool outputs use existing Session logging.

#### Token effect

Only a sent draft adds the article identity, title and URL to the conversation; browsing consumes no model tokens.

#### KV Cache effect

Sent drafts and tool results append to the conversation without rewriting its existing request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The page requires the news collector in the same profile. Feed content may be an excerpt. Collection coverage is limited to configured sources, and automatic collection stops when the local service stops.

<a id="dev-note"></a>
### Dev Note

None.
