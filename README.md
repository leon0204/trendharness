# trendHarness

English | [中文](README.zh.md)

Turn a product image into a promotional video: understand the material, write a script and shot plan, review the inputs, then ask an external generation provider to produce the video. trendHarness is an independent project built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and Cordis.

## What works

| Capability | Current implementation |
| --- | --- |
| Product image understanding | Configurable vision routes through Agnes and GLM |
| Marketing planning | Openings, highlights, scenes, narration and edit timelines |
| External video generation | Pavo CLI canvas Agent, with saved tasks and recovery |
| Subtitles | Local FFmpeg processing using the saved narration timeline |
| News videos | Planned; the news ingestion and production workflow is not complete |

The browser supports image upload, planning, generation review and result links. Pavo handles image/video generation externally; its canvas is not embedded here. Subtitles use planned timings, not automatic speech alignment. Generated output still needs review.

<a id="run"></a>

<a id="run-from-source"></a>

## Start locally

Use Node.js 24.9 or newer and the pnpm version pinned in [package.json](package.json).

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Create `.env.local` using [.env.example](.env.example) and configure your model credentials. Pavo CLI login, endpoints and local executable paths are separate setup steps; follow the [local setup guide (Chinese)](trendharness/SETUP.md). Video generation requires an available Pavo account; subtitle rendering requires FFmpeg and a Chinese font.

```sh
bash trendharness/start.sh
```

Open the login URL printed by the server. The local Web service uses port **3081**. Upload a product image and ask: **“Make a promotional video; show the plan first.”** Configure vision routes and marketing defaults on the Plugins page.

## Where to work

| Task | Entry point |
| --- | --- |
| Marketing plans and Pavo integration | [packages/workflow/marketing](packages/workflow/marketing/README.md) |
| Video subtitles and postprocessing | [packages/workflow/media-postprocess](packages/workflow/media-postprocess/README.md) |
| Vision routing and business model aliases | [llm-vision](packages/llm/llm-vision/README.md), [llm-alias](packages/llm/llm-alias/README.md) |
| Model and marketing settings UI | [packages/client/ui-settings-vision](packages/client/ui-settings-vision/README.md) |
| Local profiles and product scope | [trendharness/](trendharness/SETUP.md), [product scope (Chinese)](trendharness/PRODUCT.md) |

| Directory | Purpose |
| --- | --- |
| `apps/` | Web and CLI entry points; upstream Desktop apps |
| `packages/` | Harness infrastructure, plugins and UI components |
| `trendharness/` | Product profiles, local startup and business design |
| `config/vitest/` | API, browser, snapshot and performance test configurations |
| `docs/` | Architecture, development and project documentation |

The repository retains the DSH source workspace. A package is a module, not a separately deployed server. Start from the business entries above; [architecture](docs/architecture.md) and [development](docs/development.md) explain the underlying framework. The root `vitest.config.ts` remains the default unit-test entry; specialized suites live in `config/vitest/` and keep their existing pnpm commands.

## Configuration and data

Deployment defaults live in [trendharness/profile-bundle](trendharness/profile-bundle/cordis.patch.yml). Browser settings, sessions and task records live under the ignored `.local/harness/` directory. `.env.local`, Pavo credentials and generated media are local data, not repository content. See the [setup guide (Chinese)](trendharness/SETUP.md) before changing provider environments.

The product is in local development. Review the inherited [safety guidance](docs/project/safety.md) before running it with access to files or external services.

## License and upstream

The original [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md) are retained. [Upstream baseline](trendharness/upstream.json) records the DSH source used for this independent derivative. Upstream [brand guidelines](docs/project/brand-guidelines.md) and [contribution guidance](docs/project/contributing.md) describe the original project, not an endorsement of trendHarness.
