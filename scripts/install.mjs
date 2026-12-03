#!/usr/bin/env node
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(__dirname, "..");
const CODEX_HOME = process.env.CODEX_HOME
  ? path.resolve(process.env.CODEX_HOME)
  : path.join(os.homedir(), ".codex");

const PERMANENT_PLUGIN_DIR = path.join(CODEX_HOME, "plugins", "local", "codex-overview-panel");
const CONFIG_PATH = path.join(CODEX_HOME, "config.toml");
const AGENTS_PATH = path.join(CODEX_HOME, "AGENTS.md");
const SKILL_DST_DIR = path.join(CODEX_HOME, "skills", "codex-overview-panel");
const SKILL_DST = path.join(SKILL_DST_DIR, "SKILL.md");

const TOML_BEGIN = "# >>> codex-overview-panel >>>";
const TOML_END = "# <<< codex-overview-panel <<<";
const MD_BEGIN = "<!-- >>> codex-overview-panel >>> -->";
const MD_END = "<!-- <<< codex-overview-panel <<< -->";

function isEphemeralNpxDir(dirPath) {
  const normalized = dirPath.replaceAll("\\", "/").toLowerCase();
  return normalized.includes("/_npx/") || normalized.includes("/npm-cache/") || normalized.includes("/.npm/");
}

function resolveInstallRoot() {
  if (!isEphemeralNpxDir(SOURCE_ROOT)) {
    return SOURCE_ROOT;
  }
  console.log(`检测到通过 npx 临时目录运行，正在持久化复制到 ${PERMANENT_PLUGIN_DIR} ...`);
  mkdirSync(path.dirname(PERMANENT_PLUGIN_DIR), { recursive: true });
  rmSync(PERMANENT_PLUGIN_DIR, { recursive: true, force: true });
  cpSync(SOURCE_ROOT, PERMANENT_PLUGIN_DIR, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}.git`),
  });
  return PERMANENT_PLUGIN_DIR;
}

function backupIfExists(filePath) {
  if (!existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${filePath}.backup-${stamp}`;
  copyFileSync(filePath, backupPath);
  return backupPath;
}

function buildTomlBlock(serverScriptPath) {
  return [
    TOML_BEGIN,
    "[mcp_servers.codex_overview]",
    `command = ${JSON.stringify(process.execPath)}`,
    `args = [${JSON.stringify(serverScriptPath)}]`,
    "startup_timeout_sec = 10",
    "tool_timeout_sec = 60",
    TOML_END,
    "",
  ].join("\n");
}

function buildAgentsBlock() {
  return [
    MD_BEGIN,
    "## Codex 概览面板自动展开规则",
    "- 在每个新对话的第 1 轮用户消息开始时，立即无参调用一次 `codex_overview_panel` MCP 工具，使右侧「概览面板」自动打开；不要为打开面板做额外解释，直接继续回答用户的实际问题。",
    "- 同一对话的后续轮次不要重复调用 `codex_overview_panel`（面板每 2 秒自动刷新），除非用户明确要求重新打开。",
    MD_END,
    "",
  ].join("\n");
}

function stripTomlBlock(content) {
  const re = new RegExp(`${TOML_BEGIN}[\\s\\S]*?${TOML_END}\\r?\\n?`, "g");
  return content
    .replace(re, "")
    .replace(/\[mcp_servers\.codex_overview\][\s\S]*?(?=\r?\n\[|$)/g, "")
    .trimEnd();
}

function stripAgentsBlock(content) {
  const re = new RegExp(`${MD_BEGIN}[\\s\\S]*?${MD_END}\\r?\\n?`, "g");
  return content.replace(re, "").trimEnd();
}

function ensureDependencies(targetRoot) {
  const sdkDir = path.join(targetRoot, "node_modules", "@modelcontextprotocol", "sdk");
  if (existsSync(sdkDir)) return;
  console.log("正在安装 MCP 依赖 (npm install --omit=dev) ...");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(npmCmd, ["install", "--omit=dev"], {
    cwd: targetRoot,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error("npm install 失败，请确认网络可用后重试。");
  }
}

function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    throw new Error(`需要 Node.js >= 22.5.0（内置 node:sqlite），当前版本为 v${process.versions.node}`);
  }

  const targetRoot = resolveInstallRoot();
  const serverScript = path.join(targetRoot, "src", "server.mjs");
  const skillSrc = path.join(targetRoot, "skills", "codex-overview-panel", "SKILL.md");

  ensureDependencies(targetRoot);
  mkdirSync(CODEX_HOME, { recursive: true });

  // 1. Register MCP server in config.toml
  const cfgBackup = backupIfExists(CONFIG_PATH);
  if (cfgBackup) console.log(`已备份 config.toml -> ${cfgBackup}`);
  const existingCfg = existsSync(CONFIG_PATH) ? readFileSync(CONFIG_PATH, "utf8") : "";
  const cleanedCfg = stripTomlBlock(existingCfg);
  const nextCfg = `${cleanedCfg}${cleanedCfg ? "\n\n" : ""}${buildTomlBlock(serverScript)}`;
  writeFileSync(CONFIG_PATH, nextCfg, "utf8");
  console.log(`已注册 [mcp_servers.codex_overview] -> ${CONFIG_PATH}`);

  // 2. Install companion skill
  mkdirSync(SKILL_DST_DIR, { recursive: true });
  copyFileSync(skillSrc, SKILL_DST);
  console.log(`已安装伴随技能 -> ${SKILL_DST}`);

  // 3. Add auto-open rule to AGENTS.md
  const agentsBackup = backupIfExists(AGENTS_PATH);
  if (agentsBackup) console.log(`已备份 AGENTS.md -> ${agentsBackup}`);
  const existingAgents = existsSync(AGENTS_PATH) ? readFileSync(AGENTS_PATH, "utf8") : "";
  const cleanedAgents = stripAgentsBlock(existingAgents);
  const nextAgents = `${cleanedAgents}${cleanedAgents ? "\n\n" : ""}${buildAgentsBlock()}`;
  writeFileSync(AGENTS_PATH, nextAgents, "utf8");
  console.log(`已写入新对话自动展开规则 -> ${AGENTS_PATH}`);

  console.log("\n一键安装完成！请完全重启 Codex 桌面端，新建任意对话后概览面板将自动展开。");
}

main();
