---
description: 读图模型配置与执行。
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-vision

[English](README.md) | 中文

## 概述

TrendHarness 的读图模型优先级、营销生成画质与确认设置页。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

打开插件 → 读图模型，可调整命名路由顺序、修改服务商与模型、启停、失败切换及单模型超时。保存时一次提交全部修改，离开页面放弃未保存内容。恢复默认设置后仍需保存。

打开“插件 → 营销工作室”，查看当前规划默认值，修改视频模型偏好与清晰度目标，并设置生成前是否确认。Pavo 画布 Agent 接收偏好并核对能力，自行决定实际模型、分段和参数；提示词要求说明替换模型或无法达到的目标。指定模型模式的图像模型代码保留在折叠区域。画质保存后用于新计划，已有计划和任务保留原目标。导出清晰度不得低于视频生成清晰度。此页面仅在 Host 提供 `marketing` 时出现。

营销插件配置 `resolutionCeiling` 时，画质选项仅显示允许档位并拒绝超限草稿。显示目标用于新计划，已提交任务保留原媒体。

打开“插件 → 新闻视频”或“短剧工作室”，可分别设置“生成前确认计划”；对应工作流被提供时显示该页面。保存后下次提交即生效，包括已保存但未提交的计划，无需重启或重载插件。关闭后生成请求直接执行；明确要求“只出计划”仍停在预览。已打开的确认卡仍需回答，新闻重试也沿用此开关。后端将设置保存在可写的配置补丁中。

<a id="understand-the-implementation"></a>
## 理解实现

读图设置页仅在后端提供 `llm-vision` 配置时注册。共用设置表单使用编辑开始时的版本号提交，保存被拒绝时保留修改并显示错误。只读或保存中禁用控件。本页不读取或修改密钥。

<a id="further-exploration"></a>
## 延伸阅读

- [TrendHarness](../../../trendharness/SETUP.md)
- [LLM](../../llm/llm/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无。本页只修改配置，模型可见行为由后端读图服务负责。

#### KV 缓存影响

无直接影响；下一次读图可能选择不同适配器。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 服务商与模型须由后端适配器支持。本页不创建凭证或测试识别质量。字段提供中英文文案，其他语言目前回退到英语。

<a id="dev-note"></a>
### 开发备注

无。
