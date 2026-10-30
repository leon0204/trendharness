# TrendHarness：模型工厂与能力接入方案

状态：设计提案，业务代码尚未实现。范围是本地前后端调试、基于 DSH 源码二开、支持多家模型供应商。本文中的新增名称、配置和接口均为拟议设计。

## 1. Harness 与后端 API

Harness 的核心是执行运行时，管理模型请求、工具执行、上下文、会话与取消；HTTP API 是它对外的一种入口。TrendHarness 在本地后端运行这个核心，前端通过 HTTP 发起操作，通过 WebSocket 接收进度和结果。

```text
本地前端
  → HTTP 操作 / WebSocket 事件
  → 会话与任务 API
  → Harness 执行循环
      → 模型路由 → Provider Adapter → LLM
      → 工具注册表 → 新闻 / 转录 / 视频 / 发布适配器
  → 会话记录、来源资料、脚本版本、媒体任务与成片
```

当前 DSH Web profile 已有经过认证的 `/api/<namespace>/<method>` 调用和 `/api/remote.mux` WebSocket。其 HTTP 请求是带 `type`、`rpcId`、`method`、`payload` 的 RPC 封装，不是裸 REST JSON。`session/create`、`session/prompt`、`session/cancel` 属于已有控制面；内容项目、选题和成片属于后续业务面。

第一阶段沿用现有 API 和事件流，等内容对象明确后再增加业务接口。视频生成提交后返回任务 ID，由后台查询或回调推进状态，不让一个 HTTP 请求等待整段视频生成。

## 2. 与 Agnes Core 模型工厂的对应关系

对照依据为当前 `agnes_core` 仓库中的 `core/python/src/agnes_core/llm/__init__.py`、`registry.py`、`provider/`、`observability.py` 及 `docs/development/agnes_core_llm_guide.md`。本方案参考接口职责，不复制公司连接配置或凭据。

| 关注点 | Agnes Core 当前实现 | DSH / TrendHarness 的选择 |
| --- | --- | --- |
| 模型接入 | Provider 创建 LangChain ChatModel / Runnable；OpenAI 路径使用 LiteLLM | 沿用 DSH `LlmAdapter` 与 `ctx.llm`，输出它的流式事件，保持 Agent 循环兼容 |
| 业务选模型 | Alias、模型版本指针，必要时按 Realm 解析 | 增加轻量业务 Alias，最终解析为 provider、model 和调用参数 |
| 配置与资源生命周期 | 服务 bootstrap、Nacos 快照、共享异步 HTTP transport | 本地配置与进程生命周期；沿用 DSH 适配器的配置、凭据和请求管理 |
| 观测与错误 | 工厂包装观测，不统一承担业务超时、重试或 fallback | 复用 DSH 用量、错误和 Agent 步骤重试，业务层另管整项任务预算 |
| 工作流 | LLM 工厂只提供模型调用能力 | Harness 另负责工具循环、上下文、暂停、取消、历史与恢复 |

两者处于不同层次。Agnes Core 的 LLM 工厂对应 DSH 的模型服务和适配器部分；整个 Harness 比模型工厂多出执行循环和会话运行机制。

DSH 已有 `llm-deepseek-api-key` 与 `llm-pi-ai`。后者支持多个 Provider 路由和手工配置的兼容网关，因此首版新增重点是业务 Alias、能力校验与配置入口，不再并行维护第二套模型 transport。

## 3. 多供应商模型层设计

配置分成 Provider、Model、Alias 三层。Provider 描述连接与协议；Model 描述模型 ID、上下文、输出上限和已验证能力；Alias 表达业务用途。

| 配置层 | 必需信息 | 约束 |
| --- | --- | --- |
| Provider | 唯一 ID、协议、Base URL、凭据引用 | 同一家可以有多组连接；凭据只在后端解析 |
| Model | 模型 ID、上下文与输出上限、工具及视觉能力 | 配置和实测共同确认，不能从模型名称猜能力 |
| Alias | Provider、Model、调用参数、用途 | 调用前解析并固定；运行记录保存实际路由 |

拟议 Alias 为 `agent`、`news_summary`、`script`、`vision`、`compaction`。初期可让多个 Alias 指向同一模型，随后独立更换。该别名层尚未接入 DSH。

业务调用路径拟为：`业务 Alias → 路由与能力校验 → DSH prepareCall → 对应 Adapter → 标准流式事件 → Agent 循环`。配置更新在下一次准备请求时生效，在途请求沿用已固定的连接。切换 Provider 必须保留工具调用与结果配对，遵守各协议对历史内容的要求。

接入次序：先支持用户实际提供的 OpenAI 兼容服务或官方直连，再逐个验证 Anthropic、Google/Vertex 等需要不同协议或认证方式的服务。架构支持多家，不等于未提供凭据的每家服务都已通过验证。

首轮只做明确配置，不启用自动跨供应商 fallback。Agent 步骤重试交给现有 DSH 重试机制，避免 SDK 与 Harness 重试次数相乘。429、超时、取消、错误工具参数、流式中断和 usage 缺失都要在实际接入验收中覆盖。

暂不引入 Nacos、Realm、多租户计费或公司服务依赖。本地配置文件保存非秘密路由，`.env.local` 或 DSH 凭据存储保存 key。前端只显示供应商、模型、能力及是否已配置凭据。

## 4. 能力接入顺序

| 阶段 | 能力 | 首个验收结果 |
| --- | --- | --- |
| 1. 模型与 Harness | 多 Provider 配置、业务 Alias、流式输出、工具调用、取消、会话恢复、用量 | 两条模型路由分别完成一次工具回合；重启后可读取历史；缺 key 明确失败 |
| 2. 新闻与选题 | 真实新闻源、正文读取、URL 去重、多来源关联、来源时间、摘要 | 一条选题包含可打开的来源与带引用摘要；来源失败和正文缺失可见 |
| 3. 参考视频与脚本 | 用户提供的三个视频、音轨提取、ASR、关键帧、视觉分析、原创脚本及分镜 | 三份转录与引用时间点，可编辑的脚本版本；资料与模型判断分开 |
| 4. 媒体制作 | TTS、图片/视频生成、素材存储、FFmpeg 合成、字幕、预览 | 得到可播放成片；任务中断后查询原生成任务，不重复提交 |
| 5. 平台发布 | 抖音、小红书、视频号的独立账号与发布适配器 | 记录明确内容版本、平台任务 ID、授权和审核状态，避免结果未知时重复发布 |

新闻发布时间、抓取时间、平台热榜排名和模型推荐评分分别保存。HN 的帖子提交时间不能冒充原文发布时间；来源只返回标题时，不能把模型补写的内容标成原文事实。

ASR、TTS、图片和视频生成的接口不统一塞进聊天模型工厂。它们可共享凭据引用、日志和任务记录，但各自保留输入输出、`submit/query/cancel` 语义及能力声明。耗时工具先返回任务 ID；取消等待与取消供应商任务是两个动作。

会话历史可恢复不等于外部任务自动恢复。媒体任务须保存供应商任务 ID、请求标识、输出位置和最终状态；提交结果未知时先核对。原始资料、脚本、分镜和成片要保留版本关系。

## 5. 本地调试与下一阶段

当前先运行 DSH 自带 Web 界面与后端，采用独立数据目录。后续内容工作台可参考原 Pavo 前端设计，经同源代理访问这些 API；模型 key 留在后端。SQLite 或 JSONL 用于各自明确拥有的数据，媒体文件放本地目录，不在首版增加服务集群。

下一阶段仅实现模型配置与 Alias 的最小闭环。开始前需要确定至少一条可用连接的协议、Base URL、准确模型 ID 和凭据引用；多 Provider 配置不能仅凭 key 推断连接类型。取得第二条连接后再验收供应商切换。先完成文本和工具回合，随后接真实新闻。

## 实现定位

| 上游位置 | 用途 |
| --- | --- |
| [LLM 服务](../packages/llm/llm/src/index.ts) | Adapter 注册、请求准备、模型能力和流式结果 |
| [多供应商适配器](../packages/llm/llm-pi-ai/README.md) | Provider、协议、Base URL、模型目录和兼容参数 |
| [Agent 步骤重试](../packages/llm/llm-retry/README.md) | 已持久化步骤上的重试与取消 |
| [Agent 循环](../packages/core/agent-loop/README.md) | 模型与工具循环、会话创建和恢复 |
| [API 网关](../packages/api/gateway/README.md) | HTTP RPC 与 WebSocket 传输 |
