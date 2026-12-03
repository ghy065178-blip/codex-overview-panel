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
const LEGACY_SKILL_DIR = path.join(CODEX_HOME, "skills", "codex-overview-panel");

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

function stripTomlBlock(content) {
  const re = new RegExp(`${TOML_BEGIN}[\\s\\S]*?${TOML_END}\\r?\\n?`, "g");
  return content
    .replace(re, "")
    .replace(/\[mcp_servers\.codex_overview\][\s\S]*?(?=\r?\n\[|$)/g, "")
    .trimEnd();
}

function stripLegacyAgentsBlock(content) {
  const re = new RegExp(`\\r?\\n?${MD_BEGIN}[\\s\\S]*?${MD_END}\\r?\\n?`, "g");
  return content.replace(re, "\n").trimEnd() + "\n";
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

  // 2. Clean up any legacy AGENTS.md auto-open prompt block & skill so zero tokens are spent
  if (existsSync(AGENTS_PATH)) {
    const existingAgents = readFileSync(AGENTS_PATH, "utf8");
    if (existingAgents.includes(MD_BEGIN)) {
      const agentsBackup = backupIfExists(AGENTS_PATH);
      if (agentsBackup) console.log(`已备份 AGENTS.md -> ${agentsBackup}`);
      writeFileSync(AGENTS_PATH, stripLegacyAgentsBlock(existingAgents), "utf8");
      console.log(`已清理旧版 AGENTS.md 自动唤起规则（切换为零 Token 纯 UI 模式）`);
    }
  }

  if (existsSync(LEGACY_SKILL_DIR)) {
    rmSync(LEGACY_SKILL_DIR, { recursive: true, force: true });
    console.log(`已移除旧版伴随技能目录: ${LEGACY_SKILL_DIR}`);
  }

  console.log("\n安装完成！请完全重启 Codex 桌面端。");
  console.log("使用方式：在 Codex 右侧栏点击「+」选择「概览面板」即可零 Token 秒开并常驻跟随当前对话。");
}

main();
