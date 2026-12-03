# Codex Overview Panel（Antigravity 1:1 概览面板插件）

跨平台（macOS / Windows / Linux）一键安装的 **Codex 官方 MCP Apps 伴随面板插件**，1:1 复刻 Antigravity 右侧「概览」面板视觉与全部 10 种 3D 粒子球变形动画，支持新对话自动展开并停靠侧栏、一键收缩/伸展、图钉固定/取消固定、Codex 5h/周额度实时监控、可折叠 ETA/上下文/Token 速度扩展指标以及子智能体钻取。

---

## 一键安装（其他任何电脑均可直接使用）

> 前置要求：**Node.js >= 22.5.0**（内置 `node:sqlite`，零 C++ 编译依赖）+ **Git**。

### macOS / Linux（一行命令）
```bash
curl -fsSL https://raw.githubusercontent.com/ghy065178-blip/codex-overview-panel/main/install.sh | bash
```

### Windows PowerShell（一行命令）
```powershell
irm https://raw.githubusercontent.com/ghy065178-blip/codex-overview-panel/main/install.ps1 | iex
```

### 或者使用 npx / 手动克隆安装
```bash
# 方式 A：npx 一键安装（自动持久化复制到 ~/.codex/plugins/local/codex-overview-panel）
npx github:ghy065178-blip/codex-overview-panel

# 方式 B：手动克隆安装
git clone https://github.com/ghy065178-blip/codex-overview-panel.git
cd codex-overview-panel
node ./scripts/install.mjs
```

安装完成后，**完全退出并重启 Codex 桌面端**，新建任意对话发消息，概览面板即会自动展开并停靠在侧边小窗。

---

## 核心特性

1. **多对话独立绑定 + 新对话自动展开 + 侧栏小窗停靠**
   - 每个对话框打开的概览面板自动绑定到自身会话（`boundThreadId`），在多窗口/多对话之间切换不再串台；
   - 仅注册 OpenAI MCP Apps 的 `type: "thread"` 伴随入口，不占用全屏；
   - 后台未指定线程时自动结合 `.codex-global-state.sqlite` 的前台焦点活动时间追踪最新交互对话。
2. **顶栏平齐快捷按钮 + 可收缩展开 + 图钉固定**
   - 顶栏右侧平齐排列：**立即刷新**、**深浅主题切换**、**侧栏停靠**、**图钉固定** 与 **`⋮` 更多设置**；
   - 点击左上角 `概览` 一键收缩为单行紧凑状态条（含实时状态、用时、预计剩余、5h 与周额度）；
   - 点击图钉可锁定当前展开状态与会话。
3. **1:1 Antigravity 任务进度、阶段计时与全部 10 态 3D 粒子球动画**
   - `40×40` HiDPI 128 粒子平滑形变引擎（支持悬停微倾斜与后台自动休眠省电），覆盖全部 10 种实时状态（含 `等待模型响应 (Xs)` / `正在思考 (Xs)` 阶段秒数计时与 `>=90s` 断流警示）；
   - 1:1 复刻 `20` 点阵游标进度条、进行中步骤高亮胶囊、纵向时间线 `工具调用` 流水。
4. **真实预计完成时长倒计时（ETA）+ Codex 5h/周额度 + 自动检测更新**
   - 结合模型、提示词长度分桶、历史轮次条件剩余寿命与计划步骤权重动态推算，并在任务进度底部实时每秒倒计时；
   - 后台自动检测 GitHub 最新 Release（30 分钟缓存），发现新版时顶栏显示可点击更新胶囊并支持面板内一键更新。

---

## 本地预览与开发测试

```bash
npm test          # 运行遥测解析与 MCP stdio 协议测试
npm run preview   # 启动本地预览 http://127.0.0.1:3847/preview (Streamable HTTP: /mcp)
```

---

## 一键卸载

```bash
# macOS / Linux
node ~/.codex/plugins/local/codex-overview-panel/scripts/uninstall.mjs

# Windows PowerShell
node "$HOME\.codex\plugins\local\codex-overview-panel\scripts\uninstall.mjs"
```

卸载脚本会自动从 `~/.codex/config.toml` 与 `~/.codex/AGENTS.md` 移除本插件的标记区块，并删除伴随技能目录，不影响您的其他配置。

---

## 隐私与安全

- 全程**只读**读取本机 `~/.codex/state_5.sqlite` 与 `~/.codex/sessions/**/*.jsonl`，绝不修改 Codex 数据库或历史记录。
- 面板零外部 CDN、零网络上报（CSP `connectDomains: []`, `resourceDomains: []`）。
- 严格遵循 Codex 官方插件与 MCP Apps 规范，零魔改客户端二进制文件。
