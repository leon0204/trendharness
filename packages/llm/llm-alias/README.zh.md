---
description: "将业务模型别名解析为已固定的 DSH 供应商选择，不接管传输或凭据。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-alias

[English](README.md) | 中文

## 概述

按业务用途选择模型，同时保留现有 DSH 适配器。每个别名配置供应商、模型和可选的思考强度。调用方可解析新 Agent 的选择或准备一次模型请求；未知别名明确失败，已准备请求保留固定路由。凭据、流式输出和重试策略仍由 LLM 运行时及其调用方拥有。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

业务调用方需要以稳定名称引用可更换的模型路由时，通过 profile patch 挂载本服务。LLM 服务和被引用的适配器需分别挂载。

```yaml
- name: '@deepseek-ai/dsh-llm-alias'
  config:
    aliases:
      agent:
        provider: deepseek-official
        model: deepseek-flash
```

`resolve(alias)` 无网络请求，返回不可变选择。`prepare(alias, controls, signal, requiredInput)` 固定选择并委托 `ctx.llm.prepareCall`；流式调用时使用返回的 config。显式控制参数覆盖别名的思考强度。调用方仍负责会话历史及持久化记录。

Config 变更作用于下一次解析。已有 Agent 保留已记录的具体模型选择；别名编辑不会重定向在途请求，也不会静默改变恢复的会话。配置目录列出[可接受字段](../../../docs/config-catalog.zh.md#deepseek-aidsh-llm-alias)。

未知别名以 `UNKNOWN_MODEL_ALIAS` 失败；仅含空白的选择以 `INVALID_MODEL_ALIAS` 失败。模型未声明必需输入能力时，在模型发送前以 `UNSUPPORTED_ALIAS_INPUT` 失败。供应商、凭据和取消错误保留 DSH 的原始错误身份。任何失败都不会触发自动回退或额外重试。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

本服务每次解析读取一次 volatile 别名字典，只返回非秘密的模型选择字段。DSH 已准备调用句柄固定适配器版本。服务卸载会移除 `ctx.llmAliases`，不会卸载独立拥有生命周期的适配器。见[源码](src/index.ts)。

</details>

<a id="further-exploration"></a>
## 进一步阅读

- [LLM 服务](../llm/README.zh.md) — 已准备调用与流式语义。
- [Agent 默认模型](../../core/agent-default-model/README.zh.md) — 已解析选择的调用方。
- [LLM 子系统](../../../docs/subsystems/llm-streaming.zh.md) — 模型能力与配置。

<a id="model-experience"></a>
## 模型体验

间接影响：通过提供给调用方的具体模型选择；本服务不贡献提示词、工具 Schema 或消息。

#### KV 缓存影响

解析别名不增加请求 Token。选择不同供应商或模型可能失去供应商侧缓存复用；选择不变时，请求组装仍由调用方负责。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 别名为单层映射，不支持别名链、供应商回退或基于健康状态的路由。
- 本服务不实现资料导入、视频生成或远程业务 API。
- 能力检查依赖适配器声明，不验证视觉或长上下文质量。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文</summary>

无。

</details>
