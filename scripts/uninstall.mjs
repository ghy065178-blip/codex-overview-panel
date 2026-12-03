#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const CODEX_HOME = process.env.CODEX_HOME
  ? path.resolve(process.env.CODEX_HOME)
  : path.join(os.homedir(), ".codex");

const CONFIG_PATH = path.join(CODEX_HOME, "config.toml");
const AGENTS_PATH = path.join(CODEX_HOME, "AGENTS.md");
const SKILL_DST_DIR = path.join(CODEX_HOME, "skills", "codex-overview-panel");

const TOML_BEGIN = "# >>> codex-overview-panel >>>";
const TOML_END = "# <<< codex-overview-panel <<<";
const MD_BEGIN = "<!-- >>> codex-overview-panel >>> -->";
const MD_END = "<!-- <<< codex-overview-panel <<< -->";

function main() {
  if (existsSync(CONFIG_PATH)) {
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const re = new RegExp(`\\r?\\n?${TOML_BEGIN}[\\s\\S]*?${TOML_END}\\r?\\n?`, "g");
    const next =
      raw
        .replace(re, "\n")
        .replace(/\[mcp_servers\.codex_overview\][\s\S]*?(?=\r?\n\[|$)/g, "")
        .trimEnd() + "\n";
    writeFileSync(CONFIG_PATH, next, "utf8");
    console.log(`已从 ${CONFIG_PATH} 移除 [mcp_servers.codex_overview]`);
  }

  if (existsSync(AGENTS_PATH)) {
    const raw = readFileSync(AGENTS_PATH, "utf8");
    const re = new RegExp(`\\r?\\n?${MD_BEGIN}[\\s\\S]*?${MD_END}\\r?\\n?`, "g");
    const next = raw.replace(re, "\n").trimEnd() + "\n";
    writeFileSync(AGENTS_PATH, next, "utf8");
    console.log(`已从 ${AGENTS_PATH} 移除自动展开规则`);
  }

  if (existsSync(SKILL_DST_DIR)) {
    rmSync(SKILL_DST_DIR, { recursive: true, force: true });
    console.log(`已移除伴随技能目录: ${SKILL_DST_DIR}`);
  }

  console.log("卸载完成，重启 Codex 桌面端即可生效。");
}

main();
