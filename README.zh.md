# trendHarness

[English](README.md) | 中文

从一张商品图制作宣传视频：理解素材、生成剧本与分镜、预览确认，再调用外部生成平台出片。trendHarness 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 和 Cordis 独立开发。

## 当前能力

| 能力 | 当前实现 |
| --- | --- |
| 商品图片理解 | 支持 Agnes、GLM 等可配置视觉路由 |
| 营销规划 | 开头方式、内容亮点、场景、旁白及剪辑时间轴 |
| 外部视频生成 | 调用 Pavo CLI 画布 Agent，保存任务并支持恢复查询 |
| 字幕后处理 | 本机 FFmpeg 按已保存的旁白时间轴添加字幕 |
| 新闻视频 | 保留在产品范围中，新闻采集与出片流程尚未完成 |

网页支持上传图片、规划、生成前确认及结果链接。生图和生视频由外部 Pavo 完成，画布尚未嵌入本项目。字幕使用规划时间轴，没有自动对齐实际语音。生成结果仍需人工查看。

<a id="run"></a>

<a id="run-from-source"></a>

## 本地启动

使用 Node.js 24.9 或更高版本，以及 [package.json](package.json) 固定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm run build
```

参照 [.env.example](.env.example) 创建 `.env.local` 并配置模型密钥。Pavo CLI 登录、服务地址及本机程序路径需要单独配置，见[本地配置指南](trendharness/SETUP.md)。生成视频需要可用的 Pavo 账号；烧录字幕需要 FFmpeg 和中文字体。

```sh
bash trendharness/start.sh
```

打开服务启动后打印的登录地址，本地网页端口为 **3081**。上传商品图，说：**“帮我做一个宣传视频，先给我看计划。”** 在“插件”页面设置读图路由和营销默认值。

## 开发从哪里看

| 要修改的功能 | 代码入口 |
| --- | --- |
| 营销计划与 Pavo 接入 | [packages/workflow/marketing](packages/workflow/marketing/README.zh.md) |
| 字幕及视频后处理 | [packages/workflow/media-postprocess](packages/workflow/media-postprocess/README.zh.md) |
| 读图路由与业务模型别名 | [llm-vision](packages/llm/llm-vision/README.zh.md)、[llm-alias](packages/llm/llm-alias/README.zh.md) |
| 模型与营销设置页面 | [packages/client/ui-settings-vision](packages/client/ui-settings-vision/README.zh.md) |
| 本地配置和产品范围 | [trendharness/](trendharness/SETUP.md)、[产品范围](trendharness/PRODUCT.md) |

| 目录 | 用途 |
| --- | --- |
| `apps/` | Web、CLI 应用入口，以及上游桌面应用 |
| `packages/` | Harness 基础设施、插件和界面组件 |
| `trendharness/` | 产品配置、本地启动与业务设计 |
| `config/vitest/` | API、浏览器、会话回放和性能测试配置 |
| `docs/` | 架构、开发及项目说明文档 |

仓库保留了 DSH 源码工作区，一个包是一个模块，不代表需要单独部署一个服务。日常开发先看上面的业务入口；底层框架见[架构文档](docs/architecture.zh.md)和[开发指南](docs/development.zh.md)。根目录 `vitest.config.ts` 保留为默认单元测试入口，专项测试配置集中在 `config/vitest/`，原有 pnpm 测试命令保持不变。

## 配置与数据

部署默认值位于 [trendharness/profile-bundle](trendharness/profile-bundle/cordis.patch.yml)。网页设置、会话和任务记录保存在 Git 忽略的 `.local/harness/` 下。`.env.local`、Pavo 凭据及生成素材属于本地数据，不随仓库分发。切换服务环境前请阅读[本地配置指南](trendharness/SETUP.md)。

当前项目用于本地开发。运行前请阅读继承的[安全说明](docs/project/safety.zh.md)，了解访问本地文件和外部服务的影响。

## 许可与上游

保留原始 [MIT 许可证](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。[上游基线](trendharness/upstream.json)记录本项目二开所用的 DSH 源码。上游[品牌规范](docs/project/brand-guidelines.zh.md)及[贡献指南](docs/project/contributing.zh.md)描述的是原项目，不代表对 trendHarness 的官方背书。
