# TrendHarness

面向热点内容生产的 Harness 二开项目。当前基架直接使用本仓库内的 DSH 源码，保留其执行循环、会话、工具、LLM 适配器和 Web 界面；新闻业务、模型别名与视频工作流处于方案阶段，尚未实现。

## 本地启动

依赖 Node.js 24.9 或更高版本，以及仓库 `package.json` 固定的 pnpm。当前本机使用 Node.js 24.22.2。

```bash
cd /Users/sw/coding/trendharness
bash trendharness/start.sh
```

前后端由同一个本地服务提供，默认监听 `127.0.0.1:3081`。打开终端打印的带登录令牌的地址；直接打开裸地址可能需要登录。当前界面仍使用上游品牌，后续再制作内容工作台。

启动入口通过 DSH 的 `web` profile 加载当前源码，数据保存在 `.local/harness/`。可通过 `TRENDHARNESS_HOME`、`TRENDHARNESS_PORT` 环境变量指定独立数据目录和端口。模型凭据可放在被 Git 忽略的 `.env.local` 中；具体变量名由后续 Provider 配置确定。

## 开发入口

| 目录 | 当前职责 |
| --- | --- |
| `packages/core/` | Agent 循环、工具、会话和上下文基础接口 |
| `packages/llm/` | 模型注册、多供应商适配、流式响应、重试和用量 |
| `packages/api/` | 对前端暴露的远程调用与事件流 |
| `apps/web/`、`packages/client/` | Web 容器与界面组件 |
| `trendharness/` | 本项目启动入口、上游基线和设计方案 |

模型工厂对比、能力接入顺序和接口边界见 [设计方案](trendharness/PLAN.md)。上游技术说明保留在 [README](README.md) 与 [架构文档](docs/architecture.md) 中。

## 源码与许可

本地 Git 分支为 `feat-trend-base`，`upstream` 指向 DSH 官方仓库，`origin` 关联已有的私有 `leon0204/trend-forge` 仓库。[上游基线](trendharness/upstream.json) 中的本地 Git 标签固定了起始提交。原始 [MIT License](LICENSE) 与 [第三方声明](THIRD_PARTY_NOTICES.md) 保留。

已有 `trend-forge` 目录及私有 GitHub 仓库仍保留。本次新目录的提交尚未上传到 GitHub，不能把本地源码检出称为已创建 GitHub fork。
