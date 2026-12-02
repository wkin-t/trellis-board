# Trellis Board (Antigravity Plugin Monorepo)

一个**纯只读**的 Antigravity 桌面端 Sidecar UI 插件，参考原生 Swarm 面板的交互与主题体系，专门为 **Trellis** 工作流打造，核心解决**“创建了任务后遗忘、做着做着变成过时任务”**的痛点，并同时监控 Trellis Multi-Agent Channels。

## 功能特性

- **Tasks + 过时/遗忘任务雷达（Stale Radar）**
  - 自动读取当前 Antigravity 工作区的 `.trellis/tasks/`、`.trellis/.runtime/sessions/*.json`（及旧版 `.current-task`）与 `.trellis/tasks/archive/`。
  - 基于任务目录最新文件修改时间 + 只读 Git 漂移检测（停滞期间仓库新增 commit 数、`relatedFiles` 是否已被后续提交改动、分支/worktree 漂移），自动分层标注：**严重过时 / 开始变凉 / 会话活跃 / 近期活跃 / 已完成待归档**。
  - 支持 `3天 / 7天 / 14天` 过时阈值实时切换，以及失效 Session 指针提醒。
  - 点击任务下的 `prd.md`、`design.md`、`implement.md`、`task.json` 等文件，直接在 Antigravity 右侧编辑器打开。
  - 一键复制**复核提示词**、`task.py start` 续做命令或 `task.py archive` 归档命令（后端保持严格只读）。
- **Channels Board / Workers / Graph / Forum Threads**
  - 自动发现 `~/.trellis/channels/` 下的多 Agent 频道，优先匹配当前工作区对应的项目桶。
  - 实时轮询（ETag 短路）展示消息与事件流、Worker 生命周期与待读数、SVG 交互拓扑图与 Forum 主题帖时间线。
- **Workspace Docs**
  - 一览 `.trellis/workflow.md`、`.trellis/spec/` 规范与 `.trellis/workspace/` 进度日志，点击直开。

## Monorepo 结构

```text
trellis-board/
├── packages/
│   ├── core/      # @trellis-board/core — 纯只读扫描器（Tasks + Stale Radar + Channels + 路径安全）
│   ├── sidecar/   # @trellis-board/sidecar — Sidecar HTTP API 与独立预览服务
│   ├── ui/        # @trellis-board/ui — 零外部 CDN 的暗/亮主题自适应前端
│   └── plugin/    # 可直接挂载或打包分发的 Antigravity 插件包（plugin.json / sidecar.json / SKILL.md / logo.svg）
└── scripts/
    ├── build-plugin.mjs    # 打包自包含 dist 到 packages/plugin
    └── install-plugin.mjs  # 构建并安装为真实插件目录 ~/.gemini/config/plugins/trellis-board
```

## 合规与安全设计（Google / Antigravity ToS）

- 仅使用 Antigravity 官方公开的插件与 Sidecar 扩展接口（`plugin.json`、`sidecar.json`、`sidecar_sdk`、`SKILL.md`）。
- 绝不修改任何 Antigravity 内置文件或 `~/.gemini/config/config.json`，不调用受限 RPC。
- 严格**本地纯只读**（`allows_user_interactions: false`，仅注册 `GET` 路由），只读取本地 `.trellis/` 与 `~/.trellis/channels/`，无任何外部网络请求或 CDN 依赖。
- 所有文件打开 URI 均经 `realpath` 边界校验，拒绝工作区外路径穿越。

## 使用与开发

```powershell
# 运行全部单元测试
npm test

# 构建并安装插件到 Antigravity（写入真实目录，避免 Windows Junction 被跳过）
npm run install:plugin

# 本地浏览器独立预览（可传 ?workspace=C:\path\to\project）
npm run dev

# 仅构建自包含插件产物
npm run build:plugin
```
