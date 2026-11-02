# TrendHarness

面向营销视频生产的 Harness 二开项目，基架使用本仓库内的 DSH 源码。当前支持在网页上传商品图、读图、生成并确认营销计划、调用外部 Pavo 画布 Agent 制作视频，以及根据旁白时间轴在本地烧录字幕。「热点新闻 → 解说视频」保留在产品范围中，尚未完成业务流程。

## 本地启动

依赖 Node.js 24.9 或更高版本，以及仓库 `package.json` 固定的 pnpm。当前本机使用 Node.js 24.22.2。

```bash
pnpm install --frozen-lockfile
pnpm run build
bash trendharness/start.sh
```

前后端由同一个本地服务提供，默认监听 `127.0.0.1:3081`。打开终端打印的带登录令牌的地址；直接打开裸地址可能需要登录。界面名称为 trendHarness；交互框架仍沿用上游，后续再制作营销内容工作台。

启动入口通过 DSH 的 `web` profile 加载当前源码及 `trendharness/` 下两个配置补丁，数据保存在 `.local/harness/`。可通过 `TRENDHARNESS_HOME`、`TRENDHARNESS_PORT` 环境变量指定独立数据目录和端口。凭据放在被 Git 忽略的 `.env.local`，变量名见 [.env.example](../.env.example)；提交到仓库的配置只引用变量名。

## 模型与业务配置

底层复用 DSH 的模型适配器，上层使用 [llm-alias](../packages/llm/llm-alias/README.zh.md) 按业务名称选模型。[providers.patch.yml](../trendharness/providers.patch.yml) 配置 Agnes、智谱和 DeepSeek；[cordis.patch.yml](../trendharness/cordis.patch.yml) 配置 `agent`、`deal_script`、`news_summary`、`news_script`。当前只有 `agent` 已接入会话默认选择，其余别名供后续业务工作流调用。

新会话使用 `agent` 对应的 Agnes `agnes-2.5-flash`；已有会话保留具体模型选择。修改配置后重启本地服务即可载入新配置。Agnes 与 GLM 路由的输出上限为 8192 token、请求超时为 120 秒，可重试的请求错误最多重试 2 次；不自动将聊天切换到其他供应商。工具参数校验失败由同一 Agent 根据错误修订。读图通过独立的视觉路由执行，视频生成通过外部 Pavo CLI 执行。

[营销插件](../packages/workflow/marketing/README.zh.md)负责计划、确认、任务关联与 Pavo 接入；画布 Agent 模式只传递画质目标，由 Pavo 选择生成模型，其他模式保留显式模型配置。[视频后处理插件](../packages/workflow/media-postprocess/README.zh.md)通过本机 FFmpeg 烧录字幕。Pavo CLI、登录凭据、FFmpeg 和中文字幕字体需要单独安装或配置；当前配置使用 CN TEST，路径及服务地址见 `trendharness/profile-bundle/cordis.patch.yml`，本地凭据与产出不随仓库分发。

两条业务流程、可选输入和接入状态见 [产品范围](../trendharness/PRODUCT.md)。[输入 JSON Schema](../trendharness/schemas/project-input.schema.json) 及 [团购样例](../trendharness/examples/group-buy.json)、[新闻样例](../trendharness/examples/news.json) 用于后续前后端统一校验，目前尚无接受这些对象的业务 API。

## 开发入口

| 目录 | 当前职责 |
| --- | --- |
| `packages/core/` | Agent 循环、工具、会话和上下文基础接口 |
| `packages/llm/` | 模型注册、多供应商适配、流式响应、重试和用量 |
| `packages/api/` | 对前端暴露的远程调用与事件流 |
| `apps/web/`、`packages/client/` | Web 容器与界面组件 |
| `trendharness/` | 本项目启动入口、上游基线和设计方案 |

模型工厂对比、能力接入顺序和接口边界见 [设计方案](../trendharness/PLAN.md)。框架技术说明见[架构文档](../docs/architecture.md)；项目首页见 [README](../README.zh.md)。

## 源码与许可

`upstream` 指向 DSH 官方仓库，`origin` 关联私有 [leon0204/trendharness](https://github.com/leon0204/trendharness) 仓库。[上游基线](../trendharness/upstream.json) 记录起始提交。原始 [MIT License](../LICENSE) 与 [第三方声明](../THIRD_PARTY_NOTICES.md) 保留；该仓库是独立二开仓库，并非 GitHub fork。

## 读图模型配置

在“插件 → 读图模型”调整顺序、启停、服务商与模型名称、失败切换、单模型超时，保存后对下一次读图生效。默认依次使用 Agnes `agnes-2.5-flash`、GLM `glm-4.6v`，DeepSeek 路由保留但停用。聊天与文案模型独立配置。

聊天中上传团购截图，要求使用 `analyze_image` 读取；工具结果包含实际调用模型和尝试记录。请求成功不代表事实正确，活动年份、组合和价格仍需核对。详见[读图服务](../packages/llm/llm-vision/README.zh.md)和[配置页](../packages/client/ui-settings-vision/README.zh.md)。

读图默认值位于 `trendharness/profile-bundle/cordis.patch.yml`。启动脚本通过 `prepare-profile.mjs` 将它注册为本地 Web 配置包，页面修改写入 `.local/harness/profiles/web/cordis.patch.yml`，重启后保留。请勿通过后加载的 `--patch` 重复覆盖 `llm-vision.config`，否则页面保存会被拒绝。
