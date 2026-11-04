# trendHarness

[English](README.md) | 中文

把新闻报道和商品图片制作成短视频的本地工作台。trendHarness 理解素材、规划画面与台词、调用外部视频 Agent、检查产物，再准备发布文案。项目基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 和 Cordis 独立开发。

## 当前能力

| 能力 | 当前实现 |
| --- | --- |
| 今日新闻 | 可配置订阅源及已适配的文章、人物发言来源，支持定时采集、日期筛选、详情查看和正文配图缓存 |
| 新闻视频导演 | 基于来源编写口播、点评与表演提示，支持配置主播、新闻海报飞入及原图卡片；默认 15 秒，规划上限 30 秒，目标 HD |
| 营销与短剧 | 商品事实、开头方式、内容亮点、场景与剧本工作流；默认配置中停用，可单独启用 |
| 媒体工具 | Pavo 画布 Agent 生成与任务恢复、可复用 BGM 曲库、FFmpeg 烧录字幕和混音、产物抽帧检查 |
| 抖音发布准备 | 模型编写标题、简介和标签；浏览器脚本上传、选择第一张 AI 智能推荐封面并声明 AI 内容，停在发布前 |

默认工作台启用新闻创作。计划、新闻素材、会话和操作回执在重启后保留。各视频插件都有**生成前确认计划**开关；明确要求“只预览”时始终停在计划阶段。Pavo 提问单独处理：Harness 转交用户的回答，并可在原项目中续接已结束的轮次，避免重复提交结果未知的生成。

生图、生视频由外部 Pavo 完成，画布尚未嵌入本项目。支持时使用视频模型原生生成画面与人声。30 秒规划不代表模型支持一次生成 30 秒，可能需要缩短或由用户明确同意分段。原生字幕可能出现错字，本地字幕使用计划时间轴，没有自动对齐实际语音。检查覆盖解码、尺寸、时长、音轨存在性和抽帧；人声自然度及完整音画同步仍需人工查看。

<a id="run"></a>

<a id="run-from-source"></a>

## 本地启动

使用 Node.js 24.9 或更高版本，以及 [package.json](package.json) 固定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm run build
```

参照 [.env.example](.env.example) 创建 `.env.local` 并配置模型密钥。[本地配置指南](trendharness/SETUP.md)说明模型路由、主播图片、Pavo CLI 登录及服务地址、FFmpeg 和专用发布浏览器的设置。仓库不附带个人图片、音乐或登录数据。默认配置指向 Pavo 测试环境，需要有权限的账号和对应本机配置。

```sh
bash trendharness/start.sh
```

打开服务打印的登录地址，本地网页端口为 **3081**。进入**今日新闻**，选中新闻后点击**用这条创作**，发送已准备的草稿，按确认设置规划或生成。采集、BGM 和视频插件在各自页面配置。使用营销功能时，先启用对应插件，上传商品图并说：**“帮我做一个宣传视频，先给我看计划。”**

## 开发从哪里看

| 要修改的功能 | 代码入口 |
| --- | --- |
| 新闻采集与网页界面 | [news-collector](packages/workflow/news-collector/README.zh.md)、[ui-news](packages/client/ui-news/README.zh.md) |
| 剧本与导演方案 | [news-video](packages/workflow/news-video/README.zh.md)、[marketing](packages/workflow/marketing/README.zh.md)、[news-drama](packages/workflow/news-drama/README.zh.md) |
| 外部生成与媒体后处理 | [media-pavo](packages/workflow/media-pavo/README.zh.md)、[media-postprocess](packages/workflow/media-postprocess/README.zh.md) |
| 发布与模型设置 | [publishing](packages/workflow/publishing/README.zh.md)、[ui-settings-vision](packages/client/ui-settings-vision/README.zh.md)、[llm-alias](packages/llm/llm-alias/README.zh.md) |
| 本地配置和产品范围 | [trendharness/](trendharness/SETUP.md)、[产品范围](trendharness/PRODUCT.md) |

| 目录 | 用途 |
| --- | --- |
| `apps/` | Web、CLI 应用入口，以及上游桌面应用 |
| `packages/` | Harness 基础设施、插件和界面组件 |
| `trendharness/` | 产品配置、本地启动与业务设计 |
| `config/vitest/` | API、浏览器、会话回放和性能测试配置 |
| `docs/` | 架构、开发及项目说明文档 |

仓库保留了 DSH 源码工作区，一个包是一个模块，不代表需要单独部署一个服务。先看上面的业务入口；底层框架见[架构文档](docs/architecture.zh.md)和[开发指南](docs/development.zh.md)。专项测试配置集中在 `config/vitest/`，根目录 `vitest.config.ts` 是默认单元测试入口。

## 配置与数据

部署默认值位于 [trendharness/profile-bundle](trendharness/profile-bundle/cordis.patch.yml)。会话、网页设置、新闻、计划及任务回执保存在 `.local/harness/`。Pavo 凭据、曲库、生成素材及抖音专用浏览器配置也留在忽略的本地目录。`.env.local` 已忽略，仓库只提供空白凭据示例。不要提交个人素材、浏览器配置或运行记录导出文件。

目前只实现抖音表单准备。登录失效、验证码和页面错误会使脚本停下，等待人工处理。浏览器脚本不调用模型，绝不点击发布。其他平台、自动发布、字幕准确性保证及生产环境部署尚未实现。授权本地文件或外部服务访问前，请阅读继承的[安全说明](docs/project/safety.zh.md)。

## 许可与上游

保留原始 [MIT 许可证](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。[上游基线](trendharness/upstream.json)记录本项目二开所用的 DSH 源码。上游[品牌规范](docs/project/brand-guidelines.zh.md)及[贡献指南](docs/project/contributing.zh.md)描述的是原项目，不代表对 trendHarness 的官方背书。
