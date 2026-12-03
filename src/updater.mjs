import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const GITHUB_OWNER = "ghy065178-blip";
const GITHUB_REPO = "codex-overview-panel";
const RELEASES_LATEST_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const RAW_PACKAGE_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/package.json`;
const INSTALL_SH_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/install.sh`;
const INSTALL_PS1_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/install.ps1`;
const DEFAULT_RELEASE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const CACHE_TTL_MS = 30 * 60 * 1000;

function readCurrentVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
    return String(pkg.version || "1.1.0");
  } catch {
    return "1.1.0";
  }
}

export const CURRENT_VERSION = readCurrentVersion();

function resolveCodexHomeDir() {
  if (process.env.CODEX_HOME && process.env.CODEX_HOME.trim()) {
    return path.resolve(process.env.CODEX_HOME.trim());
  }
  return path.join(os.homedir(), ".codex");
}

function getCacheFilePath() {
  return path.join(resolveCodexHomeDir(), "cache", "codex-overview-update.json");
}

/** Compare two semver strings (ignoring leading 'v'); returns -1, 0, or 1. */
export function compareSemver(vA, vB) {
  const parse = (raw) => {
    const clean = String(raw || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0];
    const parts = clean.split(".").map((n) => {
      const parsed = Number.parseInt(n, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    });
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };
  const a = parse(vA);
  const b = parse(vB);
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

let memoryCache = null;
let inFlightCheck = null;

function buildDefaultInfo() {
  return {
    currentVersion: CURRENT_VERSION,
    latestVersion: CURRENT_VERSION,
    hasUpdate: false,
    releaseUrl: DEFAULT_RELEASE_URL,
    releaseNotes: "",
    checkedAtMs: 0,
    error: null,
  };
}

function readPersistedCache() {
  if (memoryCache) return memoryCache;
  const cachePath = getCacheFilePath();
  if (!existsSync(cachePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8"));
    if (raw && typeof raw === "object") {
      const latestVersion = String(raw.latestVersion || CURRENT_VERSION).replace(/^v/i, "");
      const info = {
        currentVersion: CURRENT_VERSION,
        latestVersion,
        hasUpdate: compareSemver(CURRENT_VERSION, latestVersion) < 0,
        releaseUrl: String(raw.releaseUrl || DEFAULT_RELEASE_URL),
        releaseNotes: String(raw.releaseNotes || ""),
        checkedAtMs: Number(raw.checkedAtMs || 0),
        error: null,
      };
      memoryCache = info;
      return info;
    }
  } catch {
    // ignore malformed cache
  }
  return null;
}

function writePersistedCache(info) {
  memoryCache = info;
  const cachePath = getCacheFilePath();
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify(info, null, 2), "utf8");
  } catch {
    // ignore cache write failure in read-only environments
  }
}

export function resetUpdaterCacheForTests() {
  memoryCache = null;
  inFlightCheck = null;
}

/**
 * Synchronous, non-blocking getter for cached update info.
 * Triggers a background refresh if cache is missing or stale.
 */
export function getCachedUpdateInfo() {
  const cached = readPersistedCache();
  const now = Date.now();
  const stale = !cached || !cached.checkedAtMs || now - cached.checkedAtMs >= CACHE_TTL_MS;
  if (stale && !inFlightCheck && !process.env.NODE_TEST_CONTEXT) {
    void checkForUpdates({ force: false }).catch(() => {});
  }
  return cached || buildDefaultInfo();
}

export async function checkForUpdates({ force = false, fetchFn = globalThis.fetch } = {}) {
  if (!force) {
    const cached = readPersistedCache();
    if (cached && cached.checkedAtMs && Date.now() - cached.checkedAtMs < CACHE_TTL_MS) {
      return cached;
    }
  }

  if (inFlightCheck) return inFlightCheck;

  const run = async () => {
    const now = Date.now();
    if (typeof fetchFn !== "function") {
      return { ...(readPersistedCache() || buildDefaultInfo()), error: "fetch unavailable" };
    }

    try {
      const res = await fetchFn(RELEASES_LATEST_URL, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "codex-overview-panel",
        },
        signal: AbortSignal.timeout(4500),
      });

      if (res.ok) {
        const data = await res.json();
        const latestVersion = String(data.tag_name || data.name || CURRENT_VERSION)
          .trim()
          .replace(/^v/i, "");
        const info = {
          currentVersion: CURRENT_VERSION,
          latestVersion,
          hasUpdate: compareSemver(CURRENT_VERSION, latestVersion) < 0,
          releaseUrl: String(data.html_url || DEFAULT_RELEASE_URL),
          releaseNotes: String(data.body || "").slice(0, 600),
          checkedAtMs: now,
          error: null,
        };
        writePersistedCache(info);
        return info;
      }
    } catch {
      // fall through to raw package.json fallback
    }

    try {
      const pkgRes = await fetchFn(RAW_PACKAGE_URL, {
        headers: { "User-Agent": "codex-overview-panel" },
        signal: AbortSignal.timeout(4500),
      });
      if (pkgRes.ok) {
        const pkg = await pkgRes.json();
        const latestVersion = String(pkg.version || CURRENT_VERSION).trim().replace(/^v/i, "");
        const info = {
          currentVersion: CURRENT_VERSION,
          latestVersion,
          hasUpdate: compareSemver(CURRENT_VERSION, latestVersion) < 0,
          releaseUrl: DEFAULT_RELEASE_URL,
          releaseNotes: "",
          checkedAtMs: now,
          error: null,
        };
        writePersistedCache(info);
        return info;
      }
    } catch (err) {
      return {
        ...(readPersistedCache() || buildDefaultInfo()),
        checkedAtMs: now,
        error: err?.message || "network error",
      };
    }

    return {
      ...(readPersistedCache() || buildDefaultInfo()),
      checkedAtMs: now,
      error: "unable to reach GitHub",
    };
  };

  inFlightCheck = run().finally(() => {
    inFlightCheck = null;
  });
  return inFlightCheck;
}

export async function applySelfUpdate() {
  const latestInfo = await checkForUpdates({ force: true });
  const hasGit = existsSync(path.join(ROOT_DIR, ".git"));

  if (hasGit) {
    const pull = spawnSync("git", ["-C", ROOT_DIR, "pull", "--ff-only"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (pull.status !== 0) {
      return {
        ok: false,
        latestVersion: latestInfo.latestVersion,
        message: `git pull 失败：${(pull.stderr || pull.stdout || "").trim() || "请检查本地改动或网络"}`,
      };
    }
    const inst = spawnSync(process.execPath, [path.join(ROOT_DIR, "scripts", "install.mjs")], {
      cwd: ROOT_DIR,
      encoding: "utf8",
      timeout: 60_000,
    });
    if (inst.status !== 0) {
      return {
        ok: false,
        latestVersion: latestInfo.latestVersion,
        message: `安装脚本失败：${(inst.stderr || inst.stdout || "").trim() || "未知错误"}`,
      };
    }
    return {
      ok: true,
      latestVersion: latestInfo.latestVersion,
      message: `已更新到 v${latestInfo.latestVersion}，请重启 Codex 桌面端使新版本生效。`,
    };
  }

  if (process.platform === "win32") {
    const ps = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm '${INSTALL_PS1_URL}' | iex`],
      { encoding: "utf8", timeout: 90_000 }
    );
    if (ps.status !== 0) {
      return {
        ok: false,
        latestVersion: latestInfo.latestVersion,
        message: `自动更新失败：${(ps.stderr || ps.stdout || "").trim() || "请检查网络"}`,
      };
    }
  } else {
    const sh = spawnSync("bash", ["-lc", `curl -fsSL '${INSTALL_SH_URL}' | bash`], {
      encoding: "utf8",
      timeout: 90_000,
    });
    if (sh.status !== 0) {
      return {
        ok: false,
        latestVersion: latestInfo.latestVersion,
        message: `自动更新失败：${(sh.stderr || sh.stdout || "").trim() || "请检查网络"}`,
      };
    }
  }

  return {
    ok: true,
    latestVersion: latestInfo.latestVersion,
    message: `已更新到 v${latestInfo.latestVersion}，请重启 Codex 桌面端使新版本生效。`,
  };
}
