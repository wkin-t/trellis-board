<div align="center">
  <img src="./packages/plugin/assets/logo.svg" width="68" height="68" alt="Trellis Board 图标" />
  <h1>Trellis Board</h1>
  <p>面向 <strong>Google Antigravity</strong> 桌面端的<strong>纯只读</strong> Sidecar UI 插件，参考原生 Swarm 面板与桌面端极简风格，为 <a href="https://www.npmjs.com/package/@mindfoldhq/trellis"><strong>Trellis</strong></a> 工作流提供实时可视化侧栏。</p>
  <p>
    <a href="./README.md">English</a> ·
    <a href="./README.zh-CN.md"><strong>中文文档</strong></a>
  </p>
  <p>
    <a href="https://github.com/wkin-t/trellis-board/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/wkin-t/trellis-board/ci.yml?branch=main&style=flat-square&label=CI" alt="CI 状态" /></a>
    <a href="./package.json"><img src="https://img.shields.io/github/package-json/v/wkin-t/trellis-board?style=flat-square&label=version&color=2563EB" alt="版本" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red?style=flat-square" alt="MITNC-1.0 许可协议" /></a>
    <img src="https://img.shields.io/badge/Antigravity-Sidecar%20Plugin-182230?style=flat-square" alt="Antigravity Sidecar 插件" />
    <a href="https://www.npmjs.com/package/@mindfoldhq/trellis"><img src="https://img.shields.io/badge/Trellis-0.6.x-0EA5E9?style=flat-square" alt="兼容 Trellis 0.6.x" /></a>
    <img src="https://img.shields.io/badge/mode-read--only-15803D?style=flat-square" alt="纯只读模式" />
    <a href="https://github.com/wkin-t/trellis-board/commits/main"><img src="https://img.shields.io/github/last-commit/wkin-t/trellis-board?style=flat-square&color=64748B" alt="最近提交" /></a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20.0.0-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20.0.0" />
    <img src="https://img.shields.io/badge/JavaScript-ESM-F7DF1E?style=flat-square&logo=javascript&logoColor=111827" alt="JavaScript ESM" />
    <img src="https://img.shields.io/badge/HTML5-Vanilla-E34F26?style=flat-square&logo=html5&logoColor=white" alt="原生 HTML5" />
    <img src="https://img.shields.io/badge/CSS-Theme%20Tokens-1572B6?style=flat-square&logo=css&logoColor=white" alt="CSS 主题变量" />
    <img src="https://img.shields.io/badge/dependencies-0%20runtime-10B981?style=flat-square" alt="零运行时依赖" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square" alt="支持全平台" />
  </p>
</div>

重点解决两个日常开发痛点：
1. **随时看清正在推进的进度**：把正在进行的父/子任务置顶，直接展开 `implement.md` 里的有序阶段与小步骤（精准高亮下一步），配 Excel 风格顶部冻结总进度栏和当前工作区改动文件。
2. **不再遗忘创建的任务**：内置**过时任务雷达（Stale Radar）**，结合停滞天数与只读 Git 漂移，自动揪出沉睡过久、分支/文件偏离或已完成未归档的任务，同时不遮挡当前工作进度。

---

## 功能特性

### 1. 任务进度、有序步骤树与过时雷达（`Tasks` 标签）
- **Excel 风格冻结总进度栏**：往下滚动查看长任务步骤或其他任务时，顶部常驻显示当前聚焦任务的标题、总进度条、当前阶段与执行顺序（支持一键回顶部）。
- **单行 Popover 进行中切换器**：按「当前会话活跃 → 优先级（`P0`–`P3`）→ 最近改动」排序，点击自绘圆角菜单一键切换多个并行任务。
- **有序阶段与小任务树（`implement.md`）**：自动解析大阶段（`##`）、子块（`###` / 加粗小节）、勾选清单（`- [x]` / `- [ ]`）、提交哈希与顶部「执行顺序」。已完成阶段自动折叠，当前阶段默认展开且阶段头/子块头吸顶；每条小任务默认精简显示 2 行，点击展开完整正文与子说明。
- **父子任务有序流水线**：完整保留 `task.json` 里 `children` / `subtasks` 的原始顺序（跨活跃目录与归档目录联合查状态），父任务继承子任务活跃时间，支持父子一键跳转。
- **过时/遗忘任务雷达**：支持 `3天 / 7天 / 14天` 阈值切换；仅对停滞达到预警天数的任务叠加 Git commit 与关联文件漂移提示，避免高频提交项目误报。支持一键复制复核提示词、`task.py start` 与 `task.py archive` 命令。
- **工作区实时改动条**：单行折叠展示只读 `git status` 正在修改的文件；点击任意改动文件或任务文档（`implement.md`、`prd.md`、`design.md`、`task.json`）直接在 Antigravity 编辑器打开。

### 2. 多 Agent 协作频道（`Board` / `Workers` / `Graph` 标签）
- 自动扫描 `~/.trellis/channels/`（或 `TRELLIS_CHANNEL_ROOT`），优先匹配当前工作区对应的项目频道。
- **Board**：实时事件与消息流，支持搜索、类型筛选（消息 / 全部事件 / 异常与打断）、按成员过滤和自动跟踪最新消息。
- **Workers**：展示各 Worker 的生命周期、待读数以及从 Claude / Codex `progress` 事件提炼的实时工具调用、MCP 调用、流式播报与最近步骤轨迹（带呼吸动效）。
- **Graph & Forum Threads**：零依赖交互式 SVG 成员通信拓扑图（点击节点直接跳转过滤消息），Forum 频道支持结构化主题帖时间线。

### 3. 项目文档与日志（`Docs` 标签）
- 一览 `.trellis/workflow.md`、`.trellis/spec/**` 规范与 `.trellis/workspace/**` 开发日志，点击直接打开。

### 4. 原生质感 & 极低资源开销
- **对齐 Antigravity 原生极简风**：无框留白、单色灰阶、自动同步宿主亮/暗主题变量（`preload.js`），零外部字体或 CDN 请求。
- **超轻性能设计**：任务目录 `mtime/size` 增量缓存 + Git `HEAD` 关联文件漂移缓存 + 归档/文档树 TTL 缓存 + ETag 短路 + 自适应轮询（平时 5 秒 / 有运行中 Worker 2 秒 / 后台 60 秒）。在 50 个活跃任务 + 327 个已归档任务的大仓实测，热轮询平均仅 **~14 ms**。

---

## 环境要求

- **Antigravity Desktop**（支持 Plugins & Sidecars）
- **Node.js `>= 20.0.0`**（零第三方 npm 运行时依赖）
- **Git**（可选，用于只读工作区改动与漂移检测）
- 使用 **Trellis** 的项目（含 `.trellis/` 或 `~/.trellis/channels/`）

---

## 快速安装

```bash
git clone https://github.com/wkin-t/trellis-board.git
cd trellis-board
npm run install:plugin
```

安装完成后：
1. 脚本会自动构建自包含产物并安装到 `~/.gemini/config/plugins/trellis-board`（绝不修改 `~/.gemini/config/config.json`）。
2. Antigravity 会自动发现并启用插件：点对话右上角 `+` 菜单选择 **Trellis** 即可打开，或在「自定义 → 插件 → Trellis Board」中开关。
3. 后续更新源码只需再跑一次 `npm run install:plugin`，运行中的 Sidecar 会检测到 `build-meta.json` 更新并在几秒内自动优雅重启加载新版。

> **Windows 说明**：Antigravity 插件目录扫描会跳过 Windows Directory Junction（`ReparsePoint`），且运行中的 Sidecar 会占用目录句柄，因此安装脚本以真实目录方式原地覆盖更新，保证升级零报错。

---

## Monorepo 目录结构

```text
trellis-board/
├── packages/
│   ├── core/      # @trellis-board/core — 纯只读扫描器、步骤解析器、状态机与路径校验
│   ├── sidecar/   # @trellis-board/sidecar — Sidecar HTTP 接口与本地独立预览服务
│   ├── ui/        # @trellis-board/ui — 零外联 CDN 的自适应前端界面
│   └── plugin/    # Antigravity 插件包（plugin.json / sidecar.json / SKILL.md / logo.svg）
└── scripts/
    ├── build-plugin.mjs    # 构建自包含 dist 到 packages/plugin
    └── install-plugin.mjs  # 构建并安装/更新到 ~/.gemini/config/plugins/trellis-board
```

---

## 本地开发与测试

```bash
# 运行全部单元测试（使用 Node 原生 node:test，零外部依赖）
npm test

# 浏览器独立预览（通过 ?workspace= 指定任意本地 Trellis 项目路径）
npm run dev
# 访问：http://127.0.0.1:4791/?workspace=C:\path\to\your\project

# 仅打包自包含插件产物
npm run build:plugin

# 打包并原地更新已安装的 Antigravity 插件
npm run install:plugin
```

---

## 安全、隐私与合规声明

- **100% 本地纯只读**：声明 `allows_user_interactions: false`，仅注册 `GET` 路由，绝不写入或修改 `.trellis/`、Git 仓库或 `~/.gemini/config/config.json`。
- **仅使用官方公开扩展机制**：严格遵循 Antigravity 公开的 `plugin.json`、`sidecar.json`、`sidecar_sdk` 与 `SKILL.md` 规范。
- **零遥测与零外联**：仅绑定本地回环 `127.0.0.1`，严格 CSP（`default-src 'self'`），不上传任何数据、不请求外部 CDN。
- **防路径穿越校验**：所有提供给编辑器打开的文件 URI 均通过 `realpath` 边界校验，限定在当前项目根目录内。

---

## 许可协议

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)
