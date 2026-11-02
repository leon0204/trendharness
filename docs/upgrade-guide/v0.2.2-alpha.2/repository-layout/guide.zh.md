---
kind: upgrade-guide
description: 专项测试配置和根目录项目文档的路径已迁移。
---

# 更新仓库路径

[English](guide.md) | 中文

## 变更

专项 Vitest 配置及共享辅助文件集中在 `config/vitest/`。根目录 `vitest.config.ts` 保留为默认单元测试入口。原有 pnpm 测试命令名称不变，使用迁移后的文件。直接传入根目录配置文件名的脚本需要更新路径。

项目说明位于 `docs/project/`，本地产品配置指南为 `trendharness/SETUP.md`。根目录 README 展示 trendHarness。源码包、已有会话、凭据及部署配置路径均未迁移。

## 迁移

1. 将 `vitest.snapshot.config.ts` 等直接路径替换为 `config/vitest/snapshot.config.ts`；`bench`、`e2e`、`expected`、`web`、`web.perf` 和 `web-stress` 同样处理。共享辅助文件为 `config/vitest/shared.ts`。
2. 更新书签：`TRENDHARNESS.md` 改为 `trendharness/SETUP.md`；`BRAND_GUIDELINES.md`、`CONTRIBUTING.md` 与 `SAFETY.md` 分别改为 `docs/project/brand-guidelines.md`、`contributing.md` 和 `safety.md`。中文版本和配对记录随文档迁移。`BENCHMARK.md` 改为 `benchmarks/running.md`。
3. 通过原有 pnpm 命令运行相关的定向测试，确认仓库路径仍可解析。产品启动和业务代码入口见根目录 README。
