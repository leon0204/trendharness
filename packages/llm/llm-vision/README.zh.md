---
description: 读图模型配置与执行。
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-vision

[English](README.md) | 中文

## 概述

按优先级调用已有适配器，通过持久化 Agent 会话完成读图。密钥由适配器管理。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

通过 TrendHarness 配置补丁加载。`routes` 配置唯一名称、服务商、模型、启停状态和可选推理级别；至少启用一项。`fallback`、`timeoutMs`、`maxTokens`、`retryableCodes` 为必填部署参数。读图设置页修改顺序、启停、模型名、失败切换和超时，保存后对下一次任务生效。

<a id="understand-the-implementation"></a>
## 理解实现

每次操作捕获一份配置，依次创建禁用工具的独立会话。图片、指令、回复和失败写入标准会话事件，上一项清理完毕才继续下一项。仅配置的错误码允许切换；用户取消、凭证无效或模型不支持图片时停止。结果包含实际服务商、模型和尝试记录。`analyze_image` 接受授权文件系统中的图片，或当前会话已有图片附件。 附件 ID 支持完整的 sha256: 形式或显示的摘要，两者都只匹配当前会话中的图片。

<a id="further-exploration"></a>
## 延伸阅读

- [TrendHarness](../../../trendharness/SETUP.md)
- [LLM](../../llm/llm/README.zh.md)

<a id="model-experience"></a>
## 模型体验

### 图片分析

#### 模型可见内容

主 Agent 获得 `analyze_image` 工具及路由指引。读图会话接收一张图片、用户提取指令和完整事实提取提示词，不提供工具。工具结果包含识别文字、不确定项、实际服务商及尝试记录。主聊天适配器仍可能收到原始上传图片；本服务负责专用分析调用。

#### Token 影响

每次操作包含一张图片和提取指令，结果文字随模型回复长度增长。

#### KV 缓存影响

每次分析创建新会话，各服务商独立缓存，切换模型可能减少缓存复用。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 请求成功不能保证识别准确。当前不包含跨模型事实投票、纯 OCR 兜底、音视频读取或媒体生成。上传图片须已存在于当前会话；本地文件支持 JPEG、PNG、WebP、GIF 扩展名。

<a id="dev-note"></a>
### 开发备注

无。
