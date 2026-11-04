---
description: "根据已有字幕时间轴处理视频的通用插件。"
kind: "package-reference"
---

# @deepseek-ai/dsh-media-postprocess

[English](README.md) | 中文

## 概述

可选的本地视频后处理插件。`video_subtitles` 将带时间轴的字幕烧录到新的 MP4，返回可编辑的 SRT/ASS 和处理记录。`ctx.mediaPostprocess.render` 向业务插件提供相同能力，不依赖营销业务或 Pavo。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

挂载插件时提供 `tools`、`fs`、`subprocess` 和 `workingDirectory`。安装支持 libass/libx264 的 FFmpeg、ffprobe 和覆盖字幕语言的字体。文件系统与子进程必须共用宿主输出目录。[本地配置](../../../trendharness/profile-bundle/cordis.patch.yml) 显式提供部署参数，其中 PingFang SC 面向 macOS；Linux 可以配置已安装的 Noto Sans CJK SC。

配置输出根目录、可执行文件、允许下载的精确 HTTPS 域名、输入大小与时长上限、处理期限、子进程输出上限、字体、相对字号、底部安全区、行数与分页上限、CRF 和编码预设。下载拒绝重定向，不传递 Pavo 凭据。本地源文件通过对话文件系统解析。处理使用无 shell 的参数数组，并禁止 FFmpeg 内部访问网络协议。

提供一个获准使用的视频文件或地址，以及按顺序排列的 `startSeconds`、`endSeconds`、`text` 字幕。可选的 `offset_seconds` 为正时整体延后，为负时提前。字幕不能重叠或超出实际视频时长。保留原时间轴中的停顿；长句按文本比例分页，不推断逐字时间。ASS 文本不能注入样式指令。

成功后返回视频、SRT、ASS 和处理记录的路径，使用 `present` 提供下载。文件存入按对话隔离的目录，重启后保留。处理记录包括源文件内容哈希、原字幕、偏移、实际分页、样式、编码参数和测得的媒体信息。原视频不会被覆盖。烧录保留源视频尺寸并复制音轨；输出检查尺寸、音轨存在性和时长。输入无效、取消、缺少编码器或验证失败时清理未交付文件。重试只会再次处理字幕，不会重新生视频。

配置可选的 `music` 并挂载 `storageDomain` 后，启用 `ctx.mediaMusic` 与 `media_music`。支持导入有限大小的音频、试听标准化音频，以及为每个工作流保存默认曲目。音乐文件位于 `outputRoot/music-library`；元数据和默认值保存在 `media_music` 存储域。新计划复制选择，之后改默认值不会影响已确认计划。上传在配置的字节上限内通过解码再编码校验标准 base64，支持数 MB 的音频。导入通过 ffprobe 校验音频和时长，统一响度，并按原文件哈希去重；曲目数量、大小、时长、默认音量与淡入淡出均可配置。

`mixMusic` 复制原视频画面数据、保留解说，对选中音乐循环或裁切、淡入淡出，并在人声出现时降低配乐。发布前检查尺寸、音轨和时长，清单保留音乐选择。输入应为无配乐视频：此操作不能分离或删除原片已有音乐。试听字节和音频内容不会进入模型上下文；工具只返回曲目元数据和本地处理结果。

`musicFile` 根据计划冻结的曲目编号，将标准化音频导出为 MP3，供生成服务作为附件上传。文件缺失时在生成前拒绝执行，宿主路径不进入模型输出；已有 M4A 试听与本地混音仍使用曲库源文件。

`mediaPostprocess.inspect` 复制授权视频，探测元数据、完整解码，保留均匀抽取的 JPEG 帧、SHA-256 摘要和 JSON 清单。调用方提供 `frameCount` 与 `frameMaxWidth`，下载和子进程沿用已有时限。它不改动原片，也不自行判断音画同步、字幕准确性或视觉质量。新闻工作流通过有日志的读图调用分析证据。取消时移除未完成文件，已完成证据归当前会话所有。

<a id="understand-the-implementation"></a>

## 理解实现

[运行时](src/runtime.ts) 负责限量下载、子进程取消、输出验证和原子交付。[字幕格式化](src/subtitles.ts) 负责时间轴检查和 SRT/ASS 生成。插件卸载会取消并等待所有正在执行的任务。通用工具和营销适配器使用同一个服务。营销适配器直接读取已保存的旁白；生成记录包含多个视频时要求选择目标。

<a id="model-experience"></a>
## 模型体验

### 字幕工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#video_subtitles) 定义工具参数。结果包含输出路径、测得的尺寸与时长、音轨存在性，以及 `timing: provided-timeline`、`audioSyncVerified: false`。本插件不注入模型提示词。

#### Token 影响

工具入参增加用户提供的文案和时间戳。结果增加有限的文件路径和媒体信息；视频字节不进入模型上下文。

#### KV Cache 影响

工具定义构成稳定请求前缀，调用与结果追加上下文。启停插件或修改工具定义可能使前缀缓存失效；字幕处理本身不替换历史消息。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 不检查提供的时间轴是否与声音一致，不进行语音转录、强制对齐，也不声称已验证口型同步。
- 使用白字描边样式，可配置字体尺寸和位置；暂无时间轴编辑器或逐字高亮。
- 不提升源视频清晰度。音轨必须兼容 MP4 容器；不支持时明确失败，不会静默丢弃音轨。
- 成功文件由文件系统保留，没有自动清理、跨对话查询、远程处理节点或中断任务恢复。重复调用会生成独立的本地输出版本。

<a id="dev-note"></a>
### 开发备注

无。
