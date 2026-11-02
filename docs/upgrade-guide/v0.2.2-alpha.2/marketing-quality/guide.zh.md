---
kind: upgrade-guide
description: 营销配置现在要求明确指定生成画质。
---

# 配置营销画质

[English](guide.md) | 中文

## 变更

营销配置必须包含 `quality` 设置。Pavo 画布 Agent 模式的新计划保存 `modelSelection: agent` 和清晰度目标，不包含具体模型；指定模型模式保留模型默认值。旧计划仍可读取，已有生成任务仍可恢复。没有画质参数的旧计划须重新保存后才能首次生成。拒绝未知计划字段的旧版读取器无法读取包含画质的新记录，因此不要针对这些记录降级营销插件。

## 迁移

1. 在 profile patch 的营销插件 `config` 下添加以下配置，包括会替换完整配置的本地覆盖文件：

```yaml
quality:
  videoModel: seedance-2-0
  videoResolution: fhd
  imageModel: nano2
  imageResolution: hd
  exportResolution: fhd
```

2. 重启 profile，检查营销插件设置。新建计划后，确认摘要包含 1080p 生成、1080×1920 导出和 2K 参考图。Pavo 画布 Agent 自行选择模型，并将目标映射到支持的参数。Harness 不预检模型，也不在 CLI 输入中绑定模型。旧版指定模型计划在预览和首次提交时同样委托外部选择，不改写记录；已有任务保留原提交内容。
