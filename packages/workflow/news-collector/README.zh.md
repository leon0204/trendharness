---
kind: package-reference
description: "保存 RSS、Atom 与 JSON 来源的新闻，区分来源日期、采集状态并提供共享工具。"
---

# @deepseek-ai/dsh-news-collector

[English](README.md) | 中文

## 概述

将配置的 RSS 与 Atom 订阅源、JSON 帖子列表和 JSON 搜索结果采集到网页和会话共享的持久新闻库。之后把每篇文章的原文正文和图片保存到本地，详情和后续创作不再依赖来源页面一直在线。采集复用网页获取能力，不调用 LLM 或付费媒体生成服务。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

[TrendHarness 配置](../../../trendharness/profile-bundle/cordis.patch.yml)提供 IT之家与 Apple 中国订阅源、经 Roll Call Factba.se 获取的特朗普 Truth Social 帖子、经 XTracker 获取的马斯克 X 帖子、两人的华尔街见闻搜索，以及默认停用的 Trump's Truth 存档备用源，使用 Asia/Shanghai 日期、30 分钟间隔和 3,000 条保留上限。用户来源设置独立于会话保存，覆盖首次启动默认值。定时采集仅在 Host 运行期间生效；重启后重新计时，不补跑停机期间的任务。

来源的 `kind` 选择响应解码方式：`feed` 读取 RSS 或 Atom，`factbase` 读取 Roll Call Factba.se 帖子，`xtracker` 读取 XTracker 的 `/api/users/<handle>/posts` 列表，`wallstreetcn` 读取华尔街见闻搜索结果并排除付费文章。只有发布此人本人帖子的来源才设置 `speaker`；这类来源的新闻带有发言人，其他来源的新闻属于报道。同时启用 Factba.se 和 Trump's Truth 存档时，同一帖子会有两条记录。

`news_refresh` 采集启用的来源，`news_list` 筛选新闻库，`news_read` 读取来源提供的内容。每个工具返回写入日志的 JSON 文本。[工具目录](../../../docs/tool-catalog.zh.md#news_list)定义准确参数。`news` Remote 命名空间提供相同操作及可取消的列表订阅。[新闻视频工作流](../news-video/README.zh.md)通过 `news` 服务读取已保存文章的 `imageUrl`。

每次采集结束后，最新且本地副本不完整的文章（最多 `maxArchivedArticles` 篇）会读取原文页，并把正文里的每张图片保存到 `<DSH_HOME>/news-images/<文章编号>/`；更早的文章留给后续轮次。打开文章时会补存仍缺的图片。图片文件只有在内容校验为 JPEG、PNG、GIF、WebP 或 AVIF 且不超过 `maxImageBytes` 后才会保留；解析到保留网段的地址会被拒绝；七牛缩略图参数会被去掉，以保存原文件。保留策略删除文章时，对应文件一并删除。`news` Remote 的 `prepare` 返回全文和每张图片的位置，`image` 针对该文章列出的地址返回一张已存图片的 data URL；原文页刷新失败时继续提供上次成功提取的内容。失败的文章在 Host 重启或有人打开前不再重试；本地写入失败会显示为页面的存储失败，并停止定时采集。

<a id="understand-the-implementation"></a>
## 理解实现

`news_collector` 存储域在配置的域存储后端中保存设置、新闻和逐来源状态。规范化后的 HTTPS 原文地址决定记录身份；移除追踪参数和片段。重复采集保留首次采集时间。“今天发布”使用来源中带时区的发布时间，“今天采集”使用首次采集时间。缺失或含糊的发布时间保持未知，两种筛选都按配置时区计算。

一次采集独占写入；并发刷新等待同一次任务。来源失败时保留旧新闻和最近成功时间，并继续处理其他来源。设置修改要求版本一致，采集期间不能保存。卸载会取消网络请求、等待写入结束并关闭存储。超量时淘汰最久未发现的新闻；移除来源不会清空历史新闻。存储失败后暂停定时重试，由操作者处理存储问题并重启服务。

XTracker 会把转帖列在被追踪账号下，所以每条新帖保存前都通过 X oEmbed 读取真实作者。其他账号的帖子或 X 不再提供的帖子不入库，并计入跳过数；运行中的采集器在列表仍包含它时不再重复查询。查询失败的帖子不入库，由下次采集重试；所有查询都失败时，来源显示 `AUTHOR_CHECK_FAILED`。查询共用单源时限和 `maxAuthorChecks`，超出任一限制的帖子留待下次采集。Factba.se 的 `[Video]` 等占位内容和 `RT` 转帖不含发言人自己的文字，同样跳过。无法读取的 JSON 响应显示 `INVALID_RESPONSE`。

图片按来源提供的 HTTPS 地址保存，不下载文件。Factba.se 的图片是帖子截图。存储域版本 1 保存的设置和新闻仍可读取；未写 `kind` 的已存来源视为订阅源。

新闻页可编辑来源、间隔与定时开关。部署配置控制时区、新闻数量、单源条数、正文长度、单源时限、响应大小、订阅刷新间隔、XTracker 帖子时间窗和作者查询预算。来源地址要求 HTTPS 且不含凭据。共享网页提供方负责传输与网络访问限制，其响应上限需要容纳订阅源大小。

<a id="model-experience"></a>
## 模型体验

### 已存新闻

#### 模型看到的内容

三个工具的说明包含来源归属、日期含义、摘要限制以及 `speaker` 与 `imageUrl` 字段。结果提供原文链接和时间戳；没有 `speaker` 的结果是报道，不是此人的原话；`imageUrl` 的相关性和使用许可未经核实。来源内容视为不可信数据。列表不携带完整正文，并受分页大小约束。`news_read` 仅加入所选文章的已存内容。本包不安装系统提示词段；短剧消费者指示模型在规划当日新闻时使用这些工具。工具输出追加到 Session 日志，后续模型请求可重建这些输入。

#### Token 影响

工具结果随新闻数量和正文长度增长，受部署预算和分页约束。

#### KV Cache 影响

已发送草稿与工具结果追加到会话，不修改已有请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 来源可能只提供摘要、旧报道或缺少发布日期。本插件不独立核实新闻，不读取需要浏览器渲染或订阅的页面，不提供全网热榜，不生成或发布视频。已存图片只受文章保留数量和单图上限约束，占用的磁盘空间会随新闻库增长；在一次抽样中，内置来源平均每篇约 1.3 MB。已存图片的使用权未经核实。来源状态展示最近一次尝试，不保留无限采集历史。[新闻页面](../../client/ui-news/README.zh.md)提供手动采集与创作草稿入口。
- 这里使用的 Factba.se、XTracker、华尔街见闻和 X oEmbed 地址可能随时变更；Factba.se、XTracker 和华尔街见闻没有为其发布文档。商用前请查看各服务条款。

<a id="dev-note"></a>
### 开发备注

无。
