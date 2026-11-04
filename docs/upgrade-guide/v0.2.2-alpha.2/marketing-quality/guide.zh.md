---
kind: upgrade-guide
description: 营销配置现在要求明确指定生成画质。
---

# 配置营销画质

[English](guide.md) | 中文

## 变更

营销配置必须包含 `quality` 设置。Pavo 画布 Agent 模式的新计划保存 `modelSelection: agent` 、清晰度目标及从 `quality.videoModel` 复制的可选 `preferredVideoModel`；指定模型模式保留模型绑定。没有偏好的旧 Agent 计划仍然有效，不会获取当前默认值。旧计划仍可读取，已有生成任务仍可恢复。尚未提交且超过当前清晰度或时长上限的计划需要重新规划。没有画质参数的旧计划须重新保存后才能首次生成。拒绝未知计划字段的旧版读取器无法读取包含画质的新记录，因此不要针对这些记录降级营销插件。

`defaultDurationSeconds` 是实时配置字段，规划和设置摘要读取同一值。YAML 仍使用数字；读取插件 Config 的 TypeScript 调用方使用 `.get()`。

## 迁移

1. 在 profile patch 的营销插件 `config` 下添加以下配置，包括会替换完整配置的本地覆盖文件：

```yaml
resolutionCeiling: hd
maxDurationSeconds: 30
quality:
  videoModel: seedance-2-0-fast
  videoResolution: hd
  imageModel: nano2
  imageResolution: hd
  exportResolution: hd
```

2. 重启 profile，检查营销插件设置。新建计划后，确认摘要包含 HD 生成、720×1280 导出、HD 参考图（当前图像模型为 2K）和 Fast 视频模型偏好。这些是目标；Pavo 画布 Agent 核对能力并说明模型替换或无法满足的目标，自行决定分段和实际参数。Harness 不预检模型，也不在 CLI 输入中绑定模型。旧版指定模型计划在预览和首次提交时同样委托外部选择，不改写记录；已有任务保留原提交内容。
