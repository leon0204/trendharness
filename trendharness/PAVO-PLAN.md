# trendHarness：Pavo 媒体能力接入方案

当前已实现 [营销插件](../packages/workflow/marketing/README.zh.md)：网页上传、模板与分镜、具名角色参考图绑定、通过 Pavo CLI 创建画布并提交 Agent、保存和恢复原任务、展示项目及结果链接。本地存储使用 storage-domain 的 JSON 后端。真实网页流程已产出双人试吃和居家卡通试吃合成草片，实际证据与质量限制见 [Pavo 画布实测](PAVO-VALIDATION.md)。以下架构描述完整目标，普通画布适配器、独立配音、字幕合成及下载入口仍待接入。

## 职责

```text
团购资料 / 新闻资料
  → 解析、核对事实与参考作品
  → LLM：口播、字幕、分镜、画面提示词
  → Harness：创建媒体任务、记录状态、安排镜头依赖
      → MediaProvider：生图 / 生视频
          → PavoCanvasCliProvider：显式创建并执行画布节点
          → PavoCanvasAgentProvider：提交创作要求，由 Pavo Agent 规划和执行
          → PavoApiProvider：后续可替换的 HTTP 实现
      → NarrationProvider：逐字配音与音频时长
      → RenderProvider：本地 FFmpeg 拼接、字幕、商品卡片
  → 本地 MP4、预览与下载
```

LLM 业务别名负责理解资料和生成脚本；媒体提供方单独保存模型目录、媒体参数与任务状态。普通画布模式由 Harness 决定镜头、模型和节点依赖；画布 Agent 模式由 Pavo 规划节点并执行。创作任务明确选择 `canvas_nodes` 或 `canvas_agent`，失败后不自动换路径或重新提交。此次需求不使用独立 `image generate` / `video generate` 路径。

## 工具与适配器

| Harness 工具 | 第一版实现 | 结果 |
| --- | --- | --- |
| `media.generate_image` / `media.generate_video` | 普通画布 `node create`、引用连线与 `node run` | 节点 ID、任务 ID、媒体资产 |
| `media.run_canvas_agent` | `agent run`，传入统一事实与创作要求 | 操作 ID、会话 ID、待确认项、媒体资产 |
| `media.get_task` / `media.resume_task` | 普通画布 `task get/resume`；Agent `agent status/resume` | 原任务状态与结果，不新建生成 |
| `media.reply_review` | 展示服务端确认问题，取得用户答案后 `agent reply` | 确认结果与原会话续跑状态 |
| `video.render` | 本地 FFmpeg + ffprobe | 校验可播放后的成片与时长 |

业务工具只接收经过验证的参数，不接受任意 Shell 命令。当前后端用 Harness 子进程服务传参数数组，不经过 Shell；制作提示词作为参数，上传图片使用临时文件。凭据由 CLI 管理，不进入提示词或工具结果。退出码与 JSON `ok/state/generated/outputs` 分别处理，不把 HTTP 成功或任务提交成功当作已生成。

完整调度器计划使用 SQLite 保存项目、镜头版本、供应商、模型、请求摘要及任务记录；当前插件通过 storage-domain 的 JSON 后端保存会话、方案、`operation_id`、账号与环境、供应商结果及产物。状态区分 running、needs_input、generated、planned、failed、cancelled、unknown；未知状态不得自动重发付费生成。CLI 等待超时只结束当前等待，不代表供应商任务已取消。

普通画布提交前保存 `request_id`，Agent 提交前保存 `operation_id`，取得响应后补充服务端请求与任务 ID。断线后恢复同一任务，取消需取得服务端结果。CLI 进程由后台任务持有，前端断开不杀掉生成任务。并发限制、单任务时限和最大镜头数采用本地配置；生成参数由实时模型目录校验。已经生成的镜头可复用，只重新生成用户选中的镜头。

## 第一条闭环

1. **资料 → 信息卡**：先做团购截图、海报和文案，确认商品、价格、时间、门店与核销条件；链接、剧本、参考视频保留统一入口并逐项接入解析器。
2. **信息卡 → 脚本**：首个样例为 15 秒、9:16 竖屏，输出可编辑口播、字幕和镜头计划；新闻使用相同分镜结构，额外保留事实引用。
3. **分镜 → 素材**：优先复用用户素材，按需生成图片和视频片段。价格、地址等准确文字由后期叠加，避免依赖视频模型绘字；商品外观发生变化的镜头需可替换。
4. **素材 → 配音与合成**：验证逐字中文配音后接 NarrationProvider；本地 FFmpeg 负责时间对齐、字幕、封面和片尾。验收为可播放、时长正确、文案一致的 MP4。
5. **成片 → 后续场景**：再加入三个参考视频的 ASR/关键帧分析、新闻采集，以及独立的平台发布适配器。

## 为什么先用 CLI

| 路径 | 当前收益 | 需要承担的工作 | 采用时机 |
| --- | --- | --- | --- |
| Harness 工具 + Pavo CLI | 复用登录、上传、恢复、下载；本地最短接通路径 | 子进程生命周期、CLI 版本与输出兼容、任务持久化 | 第一版 |
| Harness 工具 + Pavo HTTP API | 更适合服务部署、并发与多账号管理 | 鉴权、SSE、上传、错误与恢复逻辑需要按服务契约实现 | 本地闭环验证后，有部署需求时 |
| 复制 CLI 内部实现 | 可修改所有细节 | 维护分叉、重复修复、跟进协议变化 | 暂不采用 |

CLI 本身调用远端 Pavo 服务；本地运行不等于本地模型推理。后续迁移的目标是替换适配器，不是把整个 Pavo 后端复制进 trendHarness。

## 已核对的条件与缺口

当前 Harness 使用 `.local/bin/pavo` 的 `0.2.0-dev-testcn` 本地构建。新任务配置为 `testcn`：API `https://api-pavo-test.pavo-ai.cn/api`，项目网页 `https://app-test.pavo-ai.cn`；本地登录前端 `http://localhost:3002` 连接同一 CN API 并支持 CLI 回调。独立 CLI 存储为 `.local/pavo-test-cn`，凭据文件为 `credentials/testcn.json`，不会复用国际 TEST 凭据。CN 官网尚缺回调支持；本地 CN 登录和远端账号校验已通过，尚未提交 CN 生成任务。切换到官方登录网页后须重新登录以匹配凭据绑定。历史国际 TEST 项目保留原链接、凭据和任务记录，不跨环境恢复。

“插件 → 营销工作室”提供“生成前预览并确认”开关，当前开启。预览展示保存的计划、角色与商品图片绑定、目标环境和完整制作提示词；确认之前不调用外部账号预检、上传、项目创建或生成。开关在每次调用开始时读取，关闭不会批准已经打开的确认卡。模型、声音、分辨率及转场仍由 Pavo Agent 选择，预览不代表这些外部参数已锁定。

当前阶段不迁移画布或画布 Agent。Harness 负责素材理解、制作参数、确认和任务记录，外部 AIGC 提供方负责生成与合成。上一版采用六段独立的五秒视频、各段独立声音和硬切拼接；后续优先增加镜头起止状态、动作衔接、统一声音方案及供应商能力允许的帧引用，不能仅靠追加“更自然”的提示词解决。

Pavo 的音频生成属于画布节点路径。样例使用 Seed Audio 生成口播，FFmpeg 负责音轨合成、准确文字与提示字幕；音频文件成功生成不代表逐字朗读已经核验。ASR 校对、字级字幕时间与音色控制仍需单独接入。Harness 读图已有配置路由；它与 Pavo 媒体生成分别配置。

Harness 插件已先接入画布 Agent，后续仍需普通画布适配器、专用结果卡片、下载及合成入口。模型偏好需要专门设置并核对实际执行模型，不能把提示词里的模型名称视为强制参数。人物参考图、统一场景和分镜依赖已写入制作计划，但实际一致性仍需生成后逐镜检查。
