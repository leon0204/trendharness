# TrendHarness

面向自媒体新闻与营销视频生产的 Harness 二开项目，基架使用本仓库内的 DSH 源码。当前默认启用新闻视频工作流：读取新闻、寻找报道配图、生成连续解说和字幕计划、按确认开关提交 Pavo 剪辑；默认 15 秒，支持明确指定 10–30 秒。新闻视频可使用本地配置的成年主播参考图，不使用卡通短剧角色或虚构新闻剧情。默认导演配置需要将有权使用的主播图片放入 `.local/assets/news-presenter.jpg`，或通过 `TREND_NEWS_PRESENTER` 指定路径；图片不随仓库分发。短剧及营销工作流保留、默认停用，已有记录不会删除。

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

[短剧插件](../packages/workflow/news-drama/README.zh.md)单独启用时使用既有卡通主角“噜噜、噜妹”制作生活热点短剧，保存事实来源与虚构对白，生成前是否展示确认卡由插件设置决定。角色原图通过本地配置绑定，不随仓库分发；原图未绑定齐全时只能预览剧本。新会话可输入“先写一集为了省20块却多买300块的45秒虚构短剧，只预览”。[营销插件](../packages/workflow/marketing/README.zh.md)保留商品计划、确认和任务关联；画布 Agent 模式传递画质目标和视频模型偏好，由 Pavo 核对能力并选择实际模型、分段和参数；其他模式保留显式模型配置。[视频后处理插件](../packages/workflow/media-postprocess/README.zh.md)通过本机 FFmpeg 烧录字幕。Pavo CLI、登录凭据、FFmpeg 和中文字幕字体需要单独安装或配置；当前配置使用 CN TEST，路径及服务地址见 `trendharness/profile-bundle/cordis.patch.yml`，本地凭据与产出不随仓库分发。

侧边栏“今日新闻”打开[新闻采集页面](../packages/client/ui-news/README.zh.md)。默认采集 IT之家、Apple 中国、特朗普 Truth Social（Roll Call Factba.se）、马斯克 X（XTracker，只保存核对过作者的帖子）和两人的华尔街见闻搜索；Trump's Truth 存档作为备用来源默认停用。这些默认值只在首次启动时写入，已有安装请在“来源设置”添加来源、修改间隔或关闭定时采集。新闻保存在独立存储域，重启后保留；“今天发布”和“今天采集”按 Asia/Shanghai 分开筛选。“用这条创作”先准备详情页素材和会话草稿，发送后按[新闻视频工作流](../packages/workflow/news-video/README.zh.md)使用代码预取的正文及原文配图规划新闻解说视频，再按“生成前确认计划”开关继续制作。

两条业务流程、可选输入和接入状态见 [产品范围](../trendharness/PRODUCT.md)。[输入 JSON Schema](../trendharness/schemas/project-input.schema.json) 及 [团购样例](../trendharness/examples/group-buy.json)、[新闻样例](../trendharness/examples/news.json) 用于后续前后端统一校验，目前尚无接受这些对象的业务 API。

## 生成前确认

在“插件”中打开“营销工作室”“新闻视频”或“短剧工作室”，设置各自的“生成前确认计划”并保存。关闭后，生成请求完成规划便直接提交；开启后展示确认卡。明确要求“只出计划”始终停在预览。保存后下次提交立即生效，无需重启；已打开的确认卡仍需回答。当前本地配置默认关闭三个开关，用户设置保存在 `.local/harness/profiles/web/cordis.patch.yml`。

## 抖音发布

“发布”插件把文案生成和网页填写分开：Harness 根据成片、计划和原新闻生成标题、简介及话题；Playwright 只执行固定填表，不调用模型。代码在 [publishing](../packages/workflow/publishing/README.zh.md)。本地配置已加入插件及新闻会话工具白名单，加载配置后可用；独立脚本不依赖 Web 服务重启。

1. 在仓库根目录运行登录命令，在独立 Chromium 中扫码一次。登录完成后保留窗口；后续复用 `.local/douyin-publish/profile/`，登录过期才需要再次处理。脚本不导出 Cookie，也不复制普通 Chrome 的登录配置。

   ```bash
   node --import tsx/esm trendharness/douyin-publish.ts --login
   ```

2. 传入选定成片与已编写文案。视频必须是存在的绝对 MP4 路径，四个参数均必填；标签使用英文逗号分隔，不写 `#`。

   ```bash
   node --import tsx/esm trendharness/douyin-publish.ts \
     --video '/absolute/path/final.mp4' \
     --title '视频标题' \
     --caption '与成片一致的简介。消息来源：原报道。' \
     --tags '科技资讯,光通信'
   ```

3. 检查浏览器和输出中的截图。脚本选择页面第一张 AI 智能推荐封面，应用竖版与横版，填写真实话题标签并保存“内容由AI生成”。它停在发布前且保留窗口，最终发布只能手动操作。测试成片不要发布。

配置位于 [publishing.config.json](publishing.config.json)，可用 `--config` 指定另一份配置，`TREND_PUBLISH_CHROMIUM` 覆盖 Chromium 路径。使用现有 Playwright 缓存中的 Chromium，不启动 `/Applications` 中的 Chrome。独立脚本和插件保持相同浏览器启动参数，复用同一专用配置；不要同时运行两个填写任务。

每次尝试在 `.local/douyin-publish/runs/<id>/` 保存 `result.json` 和截图。缺参或文件缺失会在启动浏览器前退出；登录、滑块、验证码、页面控件变化、缺少 AI 声明、封面推荐不可用、平台报错或超时会停止并返回非零状态。已有部分填写内容保持原样；浏览器不可用时可能无法截图，以错误回执为准。`awaiting_manual_publish` 只表示表单已核对，不表示已发布。平台显示“封面诊断失败”或“参数错误”时即使封面已应用也不算通过，先在保留页面手动检查，不自动重新上传。

在 Harness 中可说：“把这个本地成片准备到抖音，生成标题、文案和话题，使用智能推荐第一张封面，停在发布前。”`publish_prepare` 保存文案和视频摘要，`publish_fill` 填写一次；重复调用返回同一回执。失败后检查当前页面，再明确要求准备新的填写尝试。草稿、登录数据和截图均在已忽略的 `.local/`，不会进入 Git。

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

三类视频均优先使用 Seedance 2.0 Mini 原生音画，一次生成整片画面与人声，不默认生成 Seed Audio 独白。模型能力不足时报告限制并建议缩短；30 秒是规划上限。新闻 BGM 作为音频附件传给 Pavo，需保留原生人声混音；外部不能完成时才对无配乐结果本地补混。
