# Codex Overview Panel（Antigravity 1:1 概览面板插件）

跨平台（macOS / Windows / Linux）一键安装的 **Codex 官方 MCP Apps 伴随面板插件**，采用 **零 Token 纯 UI 模式**：工具对对话模型完全不可见（`visibility: ["app"]`），不在对话流消耗时间或 Token；1:1 复刻 Antigravity 右侧「概览」面板视觉与全部 10 种 3D 粒子球变形动画，支持侧栏小窗停靠、一键收缩/伸展、图钉固定/取消固定、Codex 5h/周额度监控、真实每秒倒计时 ETA、可折叠上下文/Token 速度、子智能体钻取以及自动更新检测。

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

安装完成后，**完全退出并重启 Codex 桌面端**：
- 在 Codex 右侧分栏点击 **`+`** 选择 **`概览面板`** 即可零 Token 秒开，不触发模型推理、不在聊天记录插入任何消息。
- 升级自 v1.1.0 或更早版本时，安装器会自动清理 `~/.codex/AGENTS.md` 与 `~/.codex/skills/codex-overview-panel` 中的旧版模型唤起指令。

---

## 核心特性

1. **零 Token 纯 UI 启动 + 智能对话追踪 / 锁定**
   - 全部 MCP 工具均配置 `visibility: ["app"]` 与 `"openai/visibility": "private"`，彻底隐藏于模型工具列表之外，绝不占用上下文窗口或拖慢首字响应；
   - 仅注册 OpenAI MCP Apps 的 `type: "thread"` 伴随入口，支持 `clientThreadId`（`client-thread-bindings-v1`）与 `.codex-global-state.sqlite` 前台焦点活动追踪，也可点击顶栏对话胶囊一键切换监控任意对话，或点击图钉锁定当前会话。
2. **顶栏平齐快捷按钮 + 可收缩展开 + 图钉固定**
   - 顶栏右侧平齐排列：**立即刷新**、**深浅主题切换**、**侧栏停靠**、**图钉固定** 与 **`⋮` 更多设置**；
   - 点击左上角 `概览` 一键收缩为单行紧凑状态条（含实时状态、用时、预计剩余、5h 与周额度）；
   - 页面隐藏或切走标签时自动暂停后台轮询，切回立即刷新。
3. **1:1 Antigravity 任务进度、阶段计时与全部 10 态 3D 粒子球动画**
   - `40×40` HiDPI 128 粒子平滑形变引擎（支持悬停微倾斜与失焦暂停），覆盖全部 10 种实时状态（含 `等待模型响应 (Xs)` / `正在思考 (Xs)` 阶段秒数计时与 `>=90s` 断流警示）；
   - 1:1 复刻 `20` 点阵游标进度条、进行中步骤高亮胶囊、纵向时间线 `工具调用` 流水。
4. **真实预计完成时长倒计时（ETA）+ Codex 5h/周额度 + 自动检测更新**
   - 结合模型、提示词长度分桶、历史轮次条件剩余寿命与计划步骤权重动态推算，并在任务进度底部实时每秒倒计时；
   - 后台自动检测 GitHub 最新 Release（30 分钟缓存），发现新版时顶栏显示可点击更新胶囊并支持面板内一键更新。

---

## 本地预览与开发测试

```bash
npm test          # 运行遥测解析、自动更新与 MCP stdio 协议测试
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

卸载脚本会自动从 `~/.codex/config.toml` 与 `~/.codex/AGENTS.md` 移除本插件的标记区块，并清理相关目录，不影响您的其他配置。

---

## 隐私与安全

- 全程**只读**读取本机 `~/.codex/state_5.sqlite`、`~/.codex/.codex-global-state.sqlite` 与 `~/.codex/sessions/**/*.jsonl`，绝不修改 Codex 数据库或历史记录。
- 面板零外部 CDN、零网络上报（CSP `connectDomains: []`, `resourceDomains: []`）。
- 严格遵循 Codex 官方插件与 MCP Apps 规范，零魔改客户端二进制文件。
