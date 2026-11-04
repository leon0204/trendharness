# trendHarness

English | [中文](README.zh.md)

A local workspace for turning news reports and product images into short videos. trendHarness reads source material, plans what to show and say, calls an external video Agent, checks returned media and prepares publication copy. Built independently on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and Cordis.

## What works

| Capability | Current implementation |
| --- | --- |
| Today's news | Configurable feeds and supported article/post sources, scheduled collection, date filters, detail views and cached article text/images for creation |
| News video direction | Source-based narration, commentary, delivery cues, a configured presenter, flying news posters and image cards; default 15 seconds, planning up to 30 seconds, HD target |
| Marketing and short dramas | Optional workflows for product facts, opening hooks, highlights, scenes and scripts; disabled in the default profile |
| Media tools | Pavo canvas Agent generation and task recovery, a reusable BGM library, FFmpeg subtitle burn-in/mixing and sampled output inspection |
| Douyin publishing preparation | Model-written title, caption and tags; deterministic browser upload, first AI-recommended cover and AI declaration; stops before Publish |

The default workspace enables news creation. Plans, source materials, conversation history and operation receipts survive restart. Each video workflow has a **Confirm the plan before generation** switch; an explicit request to preview only always stops at the plan. Pavo questions are separate: Harness forwards the user's answer and can continue an ended turn in the same project without duplicating an uncertain submission.

Pavo generates the media externally; its canvas is not embedded here. Video and speech use native audio/video generation where supported. A 30-second plan does not guarantee a model supports a 30-second request: a shorter plan or explicitly approved segmentation may be required. Native subtitles can contain errors. Local subtitle timings come from the plan, not measured speech alignment. Inspection covers decoding, dimensions, duration, audio presence and sampled frames; speech naturalness and full synchronization still need human review.

<a id="run"></a>

<a id="run-from-source"></a>

## Start locally

Use Node.js 24.9 or newer and the pnpm version pinned in [package.json](package.json).

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Create `.env.local` using [.env.example](.env.example) and configure your model credentials. The [setup guide (Chinese)](trendharness/SETUP.md) covers model routes, the presenter image, Pavo CLI login/endpoints, FFmpeg and the dedicated publishing browser. Personal images, music and login data are not included. The checked-in profile targets a Pavo test environment and needs an authorized account and matching local configuration.

```sh
bash trendharness/start.sh
```

Open the login URL printed by the server; the local Web port is **3081**. On **Today's news**, choose an article and select **Create with this**. Send the prepared draft to plan or generate according to your confirmation setting. Configure collection, BGM and video workflows on their pages. To use marketing, enable its plugin, upload a product image and ask: **“Make a promotional video; show the plan first.”**

## Where to work

| Task | Entry point |
| --- | --- |
| News collection and browser UI | [news-collector](packages/workflow/news-collector/README.md), [ui-news](packages/client/ui-news/README.md) |
| Scripts and direction | [news-video](packages/workflow/news-video/README.md), [marketing](packages/workflow/marketing/README.md), [news-drama](packages/workflow/news-drama/README.md) |
| External generation and media processing | [media-pavo](packages/workflow/media-pavo/README.md), [media-postprocess](packages/workflow/media-postprocess/README.md) |
| Publishing and model settings | [publishing](packages/workflow/publishing/README.md), [ui-settings-vision](packages/client/ui-settings-vision/README.md), [llm-alias](packages/llm/llm-alias/README.md) |
| Local setup and product scope | [trendharness/](trendharness/SETUP.md), [product scope (Chinese)](trendharness/PRODUCT.md) |

| Directory | Purpose |
| --- | --- |
| `apps/` | Web and CLI entry points; upstream Desktop apps |
| `packages/` | Harness infrastructure, plugins and UI components |
| `trendharness/` | Product profiles, local startup and business design |
| `config/vitest/` | API, browser, snapshot and performance test configurations |
| `docs/` | Architecture, development and project documentation |

The repository retains the DSH source workspace. A package is a module, not a separately deployed server. Start with the business entries above; [architecture](docs/architecture.md) and [development](docs/development.md) explain the framework. Specialized test configurations live in `config/vitest/`; the root `vitest.config.ts` is the default unit-test entry.

## Configuration and data

Deployment defaults live in [trendharness/profile-bundle](trendharness/profile-bundle/cordis.patch.yml). Sessions, browser settings, news, plans and task receipts live under `.local/harness/`. Pavo credentials, music, generated media and the dedicated Douyin browser profile also stay in ignored local directories. `.env.local` is ignored; the repository contains only empty credential examples. Do not commit personal material, browser profiles or runtime exports.

Only Douyin form preparation is implemented. Login expiry, CAPTCHA and page errors stop the script for manual handling. The script does not call a model and never clicks Publish. Other platforms, automatic publication, guaranteed subtitle accuracy and production hosting are not implemented. Review the inherited [safety guidance](docs/project/safety.md) before granting file or external-service access.

## License and upstream

The original [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md) are retained. [Upstream baseline](trendharness/upstream.json) records the DSH source used for this independent derivative. Upstream [brand guidelines](docs/project/brand-guidelines.md) and [contribution guidance](docs/project/contributing.md) describe the original project, not an endorsement of trendHarness.
