---
description: "在明确的账号环境中提交与恢复 Pavo 画布操作，并限制本地等待时间。"
kind: "package-reference"
---

# @deepseek-ai/dsh-media-pavo

[English](README.md) | 中文

## 概述

创建画布、提交已有制作提示词，并恢复原操作。参考图片可选。登录凭据保存在 Pavo CLI（命令行界面）的凭据存储中；调用工作流负责用户确认和持久任务记录。

## 目录

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用此包

将[本地配置包](../../../trendharness/profile-bundle/cordis.patch.yml)中的 `media-pavo` 条目与调用它的工作流一同挂载。[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-media-pavo)定义 CLI 路径、端点和等待限制。加载插件不会登录或生成媒体。

调用方先保存操作标识再提交，在结果不确定时恢复该标识。`identity` 将恢复限制在原环境和登录端点，工作流还需核对账号。`destination` 提供可供确认的端点，不含凭据路径。营销插件使用现有 `pavo` 配置复用同一 provider 类。

工作流可通过 `referenceUrls` 附加已检索的 HTTPS 图片，顺序在本地 `referenceFiles` 之后。远程图片需要配置 `referenceDownload` 的 HTTPS 域名白名单、字节上限及下载时限；null 或省略时停用。下载拒绝重定向和不支持的图片格式，再通过 CLI 上传及审核，获得第一方永久地址后才提交 Agent。调用方负责选图与来源关联。准备失败会返回失败回执，不启动视频生成；已提交但结果未知的操作仍需恢复查询。

`audioFiles` 接收子进程文件系统中的可选本地音频路径，在所有图片后上传，并作为 audio 类型输入。音频检查接受 `passed` 或 CLI 针对音频返回的 `not_required`；失败或类型不符时在 Agent 提交前返回 `PAVO_AUDIO_UPLOAD`。图片仍须 `passed`。`nativeAudioDirection` 提供共用的原生人声指令，不强制或验证远端选模。

`maxReferenceImages` 限制本地与远端图片的合计传输数量，省略时为十张；超出后在上传和 Agent 提交前返回 `PAVO_REFERENCE_LIMIT`。本地新闻配置包将预算提高到四十张。这不代表生成模型支持相同数量；外部 Agent 必须另行核对，不能悄悄漏掉参考图。

`resolveMediaReply` 根据当前 `canvas_feedback` 单选卡校验用户的明确选择。调用方先保存返回的回复记录，再调用 `reply`；记录使用外层事件编号及 CLI 派生的回复操作编号。中断后恢复回复编号，不再恢复此前的生成编号。CLI 的 `--operation-id` 用于指定已有操作，不能指定新的回复编号。其他确认卡暂不支持自动转发，需在原 Pavo 项目中处理。

终态 Agent 响应在 `message` 中保留原文，包括单轮时长上限等说明。`continue` 根据用户明确要求，在原会话启动新一轮，不重新上传参考素材。调用方须先确认前一轮已结束并持久化新的操作 ID；新一轮结果未知时仅用 `resume` 恢复查询，不重复提交。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

[Provider](src/provider.ts)通过参数数组启动有界子进程，并校验 CLI 响应。多张参考图按顺序上传，随后通过一个输入文档提交。等待结束或失败后删除临时输入文档及下载图片。调用方负责取消，并在释放此服务前等待操作结束；本地取消不代表远端任务取消。

</details>

<a id="model-experience"></a>
## Model Experience

### 工作流拥有的请求

#### What the model sees

`ctx.pavoMedia` 不注册模型工具或提示词段落。调用工作流提供外部提示词并展示 provider 回执。Pavo 选择生成模型，此传输层不发送模型绑定。

#### Token effect

不直接增加主模型上下文。外部请求包含提供的提示词与可选图片。

#### KV Cache effect

此传输层不改变主模型前缀。外部请求的缓存由 Pavo 及其选择的模型负责。

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Provider 不负责用户确认、持久化、费用限制、远端取消或产物质量核验。完成回执可能包含尚未合成的片段。

<a id="dev-note"></a>
### 开发备注

无。
