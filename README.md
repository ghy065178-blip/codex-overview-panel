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

1. **新对话自动展开 + 侧栏小窗停靠**
   - 仅注册 OpenAI MCP Apps 的 `type: "thread"` 伴随入口，不占用全屏；
   - 初始化时自动申请停靠右侧伴随分栏，并支持通过面板右上角侧栏按钮随时切换停靠/内嵌；
   - 安装器自动写入首轮唤起规则到 `~/.codex/AGENTS.md` 与伴随技能，后续由面板每 2 秒静默自刷新。
2. **可收缩展开 + 图钉固定 / 取消固定**
   - 点击左上角 `概览` 一键收缩为单行紧凑状态条（含实时状态、用时、5h 与周额度）；
   - 点击右上角图钉可固定/取消固定（固定时锁定展开状态与当前监控会话，本地持久化）；
   - 点击 `⋮` 菜单可开关扩展指标、3D 粒子动画、自动刷新、深浅主题及切换监控会话。
3. **1:1 Antigravity 任务进度与全部 10 态 3D 粒子球动画**
   - 128 粒子 3D 平滑形变引擎（支持鼠标悬停微倾斜），覆盖全部 10 种实时状态：
     - `connecting`：等待模型响应 / 子智能体协作 / 重试（26 星座节点 + 近邻连线 + 脉冲光点）
     - `solving`：思考推演（8×16 经纬球交替旋转与锁定扭转）
     - `searching`：检索与只读工具（斐波那契点球 + 经线雷达扫描）
     - `working`：执行与写入工具（球面涡旋粒子群）
     - `composing`：流式生成回复（丝绸波纹球面）
     - `breathing`：等待用户确认（双层同心呼吸圆环）
     - `complete`：已完成（点阵圆环 + 勾选）
     - `stopped`：已停止（点阵圆环 + 方块）
     - `error`：出错（抖动点阵圆环 + 感叹号）
     - `idle`：空闲（稀疏静止圆环）
   - 20 点阵胶囊游标进度条、进行中步骤高亮胶囊、可展开的真实 `工具调用` 流水与实时用时。
4. **Codex 5h / 周额度 + 可折叠扩展指标 + 子智能体监控**
   - 底部进度光条胶囊实时展示 Codex 5h 与周限额及重置倒计时；
   - 可折叠 `扩展指标` 区提供预计完成时长（ETA）、上下文占用环与缓存命中率、Token 速度折线图；
   - 有子智能体时展示单行列表并支持点击钻取与返回主线程。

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
