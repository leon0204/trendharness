---
kind: package-reference
description: "Retain RSS and Atom news with explicit source dates, collection status and shared tools."
---

# @deepseek-ai/dsh-news-collector

English | [中文](README.zh.md)

## Summary

Collect configured RSS and Atom feeds, JSON post listings and JSON search results into a durable library shared by browser pages and conversations. Each article's original text and images are then saved locally, so details and later creation do not depend on the source page staying online. Collection uses the web fetch capability, without an LLM or paid media call.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The [TrendHarness bundle](../../../trendharness/profile-bundle/cordis.patch.yml) supplies IT Home and Apple China feeds, Trump's Truth Social posts through Roll Call Factba.se, Musk's X posts through XTracker, Wallstreetcn searches for both people, a disabled Trump's Truth archive as a backup, Asia/Shanghai dates, a 30-minute interval and a 3,000-article retention limit. User source settings are saved independently of sessions and override first-run defaults. Automatic collection runs only while the Host is running; restart starts a fresh interval, without replaying missed ticks.

A source `kind` selects its response decoder: `feed` reads RSS or Atom, `factbase` reads Roll Call Factba.se posts, `xtracker` reads an XTracker `/api/users/<handle>/posts` listing, and `wallstreetcn` reads Wallstreetcn search results and leaves out paid articles. Set `speaker` only on a source that publishes that person's own posts; articles from it carry the speaker, and articles from other sources are reports. Enabling both Factba.se and the Trump's Truth archive produces two records for one post.

`news_refresh` collects enabled sources, `news_list` filters the retained library, and `news_read` reads source-provided text. Each tool returns logged JSON text. The [tool catalog](../../../docs/tool-catalog.md#news_list) owns exact arguments. The `news` Remote namespace serves the same operations and a cancellable page stream. The [news-video workflow](../news-video/README.md) reads a retained article's `imageUrl` through the `news` service.

After each collection the newest articles without a complete local copy, up to `maxArchivedArticles`, have their original page read and every body image saved below `<DSH_HOME>/news-images/<article id>/`; older articles wait for later passes. Opening an article saves whatever is still missing. An image file is kept only after its contents are verified as JPEG, PNG, GIF, WebP or AVIF within `maxImageBytes`, addresses resolving to reserved networks are refused, and Qiniu thumbnail parameters are removed so the original file is saved. Saved files are deleted when retention removes their article. The `news` Remote `prepare` method returns the full text with each image's position, `image` returns one saved image as a data URL for an address listed in that article, and a failed page refresh keeps serving the last successful extraction. An article that fails is skipped until the Host restarts or someone opens it, and a local write failure appears as the page's storage failure and stops scheduled collection.

<a id="understand-the-implementation"></a>
## Understand the implementation

The `news_collector` storage domain retains settings, articles and per-source status under the configured domain storage backend. Canonical HTTPS article URLs determine identity; tracking parameters and fragments are removed. Recollection preserves first collection time. Published-today uses a zoned source timestamp; collected-today uses first collection time. Missing or ambiguous publication times remain unknown. Both filters use the configured timezone.

One collection owns writes; simultaneous refreshes join it. Source failures retain earlier articles and last-success timestamps and do not stop other sources. Settings require the current revision and cannot change during collection. Disposal aborts network calls, drains writes and closes storage. Retention removes least recently seen articles; source removal does not erase retained articles. A storage failure stops scheduled retries until the operator resolves storage and restarts the service.

XTracker lists reposts under the tracked account, so each new post's true author is read from X oEmbed before it can be saved. A post by another account, or one X no longer serves, is left out and counted as skipped; the running collector does not look it up again while the listing contains it. A post whose lookup fails is left out and retried by the next collection, and the source reports `AUTHOR_CHECK_FAILED` when no lookup succeeded. Lookups share the per-source deadline and `maxAuthorChecks`; posts beyond either wait for the next collection. Factba.se placeholders such as `[Video]` and `RT` reposts carry no words of the speaker and are also skipped. An unreadable JSON response reports `INVALID_RESPONSE`.

Images are retained as source-provided HTTPS addresses, never downloaded. A Factba.se image is a screenshot of the post. Settings and articles saved by domain version 1 remain readable; a saved source without `kind` is a feed.

Sources, interval and automatic collection are editable in the news page. Deployment config owns timezone, article count, per-feed count, content length, per-source deadline, response bytes, watch interval, the XTracker post window and the author lookup budget. Source URLs require HTTPS without credentials. The shared web provider owns transport and egress rules; its response cap must admit the configured feed size.

<a id="model-experience"></a>
## Model Experience

### Retained news

#### What the model sees

The three tool descriptions explain source attribution, the two date meanings, excerpt limitations, and the `speaker` and `imageUrl` fields. Results include source links and timestamps; a row without `speaker` is a report rather than the person's words, and `imageUrl` has unverified relevance and usage rights. Source content is untrusted data. List results omit full article content and are bounded by page size. `news_read` adds only the selected retained body. No system-prompt section is installed by this package; the news-drama consumer instructs its model to use these tools before planning current-news episodes. Tool output appends to Session logs and can be reconstructed for later model requests.

#### Token effect

Tool results grow with article count and content length, bounded by deployment budgets and pagination.

#### KV Cache effect

Sent drafts and tool results append to the conversation without rewriting its existing request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Sources may contain excerpts, older stories or no publication date. This collector does not independently verify reports, read pages that need browser rendering or a subscription, rank internet-wide trends, generate video or publish posts. Saved images are limited only by the article retention count and per-image limits, so disk use grows with the library; the shipped sources averaged about 1.3 MB per article in one sample, and usage rights for saved images remain unverified. The source status displays the latest attempt, not an unlimited collection history. The [news page](../../client/ui-news/README.md) offers manual collection and creation drafts.
- The Factba.se, XTracker, Wallstreetcn and X oEmbed addresses used here change without notice from this project's perspective; Factba.se, XTracker and Wallstreetcn publish no documentation for them. Check each service's terms before commercial use.

<a id="dev-note"></a>
### Dev Note

None.
