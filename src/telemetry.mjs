import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DEFAULT_CONTEXT_WINDOW = 200_000;
const BASELINE_CACHE_TTL_MS = 30_000;
const QUOTA_CACHE_TTL_MS = 15_000;
const STALL_WARN_MS = 90_000;

const SEARCH_TOOL_RE =
  /search|read|view|grep|find|list|glob|browse|inspect|resource|fetch|web|doc|wiki|outline|symbol|lookup|query|cat|ls/i;
const CONNECT_TOOL_RE =
  /subagent|spawn_agent|swarm|agent|message|mcp|connect|sync|remote|ssh|quota|account|auth|login|wait/i;
const READONLY_SHELL_RE = /^\s*(ls|cat|head|tail|grep|rg|find|fd|pwd|which|git\s+(status|diff|log|show|branch))\b/i;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let baselineCache = { at: 0, codexHome: "", data: null };
let quotaCache = { at: 0, codexHome: "", data: null };

export function resolveCodexHome(override) {
  if (override && typeof override === "string" && override.trim()) {
    return path.resolve(override.trim());
  }
  if (process.env.CODEX_HOME && process.env.CODEX_HOME.trim()) {
    return path.resolve(process.env.CODEX_HOME.trim());
  }
  return path.join(os.homedir(), ".codex");
}

function safeJsonParse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function parseTimestampMs(ts) {
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return ts > 1e12 ? ts : ts * 1000;
  }
  if (typeof ts === "string" && ts) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function cleanTitle(raw, fallback = "未命名会话") {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const reqIdx = trimmed.indexOf("## My request:");
  const extracted = reqIdx >= 0 ? trimmed.slice(reqIdx + "## My request:".length).trim() : trimmed;
  const firstLine = extracted.split(/\r?\n/).find((l) => l.trim().length > 0) || extracted;
  const cleaned = firstLine.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned || fallback;
}

function cleanReasoningTitle(summaryArr) {
  if (!Array.isArray(summaryArr) || summaryArr.length === 0) return null;
  const text = String(summaryArr[0] ?? "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > 72 ? `${text.slice(0, 69)}...` : text;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp(Math.ceil(sorted.length * p) - 1, 0, sorted.length - 1);
  return sorted[idx];
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function formatMinSec(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function getPromptBucket(chars) {
  if (!Number.isFinite(chars) || chars <= 120) return "short";
  if (chars <= 700) return "medium";
  return "long";
}

function extractUserPromptChars(content) {
  if (typeof content === "string") {
    if (content.includes("# AGENTS.md instructions")) return 0;
    return content.trim().length;
  }
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const text = typeof part.text === "string" ? part.text : "";
    if (!text || text.includes("# AGENTS.md instructions")) continue;
    total += text.trim().length;
  }
  return total;
}

function extractToolSummary(name, rawArgs) {
  let args = rawArgs;
  if (typeof args === "string") {
    const parsed = safeJsonParse(args);
    if (parsed && typeof parsed === "object") args = parsed;
  }
  if (args && typeof args === "object") {
    const cmd = args.cmd || args.command || args.CommandLine;
    if (typeof cmd === "string" && cmd.trim()) {
      const compact = cmd.trim().replace(/\s+/g, " ");
      return compact.length > 56 ? `${compact.slice(0, 53)}...` : compact;
    }
    const targetPath = args.path || args.Path || args.file_path || args.query;
    if (typeof targetPath === "string" && targetPath.trim()) {
      const compact = targetPath.trim();
      return compact.length > 56 ? `...${compact.slice(-53)}` : compact;
    }
  }
  return name;
}

function classifyToolOrbMode(name, summary) {
  const hint = `${name || ""} ${summary || ""}`;
  if (CONNECT_TOOL_RE.test(name || "")) return "connecting";
  if (SEARCH_TOOL_RE.test(name || "")) return "searching";
  if ((name === "exec" || name === "shell" || name === "run_command") && READONLY_SHELL_RE.test(summary || "")) {
    return "searching";
  }
  if (CONNECT_TOOL_RE.test(hint)) return "connecting";
  return "working";
}

function findRecentRolloutFiles(codexHome, limit = 25) {
  const sessionsRoot = path.join(codexHome, "sessions");
  if (!existsSync(sessionsRoot)) return [];

  const collected = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = statSync(fullPath);
          collected.push({ path: fullPath, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // ignore
        }
      }
    }
  };

  walk(sessionsRoot);
  collected.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return collected.slice(0, limit);
}

function openStateDb(codexHome) {
  const dbPath = path.join(codexHome, "state_5.sqlite");
  if (!existsSync(dbPath)) return null;
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Reads UI focus / thread-switch activity timestamps from `.codex-global-state.sqlite`.
 * Keys look like `["local","01a23c02-ef75-7451-9a2a-7e61770990f4"]`.
 */
export function readUserActivityTimes(codexHome) {
  const result = new Map();
  const dbPath = path.join(codexHome, ".codex-global-state.sqlite");
  if (!existsSync(dbPath)) return result;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT value FROM settings WHERE key = 'thread-user-activity-times-v1'")
      .all();
    for (const row of rows) {
      const parsed = safeJsonParse(row?.value);
      if (!parsed || typeof parsed !== "object") continue;
      for (const [rawKey, rawTs] of Object.entries(parsed)) {
        const ts = Number(rawTs);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        let threadId = null;
        const keyParts = safeJsonParse(rawKey);
        if (Array.isArray(keyParts)) {
          for (const part of keyParts) {
            const m = String(part || "").match(UUID_RE);
            if (m) {
              threadId = m[0];
              break;
            }
          }
        }
        if (!threadId) {
          const m = rawKey.match(UUID_RE);
          if (m) threadId = m[0];
        }
        if (threadId) {
          const prev = result.get(threadId) || 0;
          if (ts > prev) result.set(threadId, ts);
        }
      }
    }
  } catch {
    // Graceful fallback when global state SQLite is locked or unavailable
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
  return result;
}

export function listRecentThreads({ codexHome: customHome, limit = 20, includeSubagents = false } = {}) {
  const codexHome = resolveCodexHome(customHome);
  const userActivityMap = readUserActivityTimes(codexHome);
  const db = openStateDb(codexHome);
  if (db) {
    try {
      const childRows = db
        .prepare("SELECT parent_thread_id, child_thread_id, status FROM thread_spawn_edges")
        .all();
      const childSet = new Set(childRows.map((r) => r.child_thread_id));
      const childCountByParent = new Map();
      const activeChildCountByParent = new Map();
      for (const row of childRows) {
        childCountByParent.set(row.parent_thread_id, (childCountByParent.get(row.parent_thread_id) || 0) + 1);
        if (row.status === "open") {
          activeChildCountByParent.set(
            row.parent_thread_id,
            (activeChildCountByParent.get(row.parent_thread_id) || 0) + 1
          );
        }
      }

      const fetchLimit = Math.max(limit * 4, 80);
      const rows = db
        .prepare(
          `SELECT id, rollout_path, title, first_user_message, model, reasoning_effort,
                  tokens_used, agent_nickname, agent_role, cwd, archived,
                  COALESCE(updated_at_ms, updated_at * 1000) AS updated_at_ms,
                  COALESCE(created_at_ms, created_at * 1000) AS created_at_ms,
                  COALESCE(recency_at_ms, recency_at * 1000, 0) AS recency_at_ms
           FROM threads
           WHERE archived = 0
           ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC
           LIMIT ?`
        )
        .all(fetchLimit);

      const items = [];
      for (const r of rows) {
        const isSubagent = childSet.has(r.id);
        if (!includeSubagents && isSubagent) continue;
        const updatedAtMs = Number(r.updated_at_ms || 0);
        const recencyAtMs = Number(r.recency_at_ms || 0);
        const userActivityAtMs = userActivityMap.get(r.id) || 0;
        const effectiveActiveMs = Math.max(updatedAtMs, recencyAtMs, userActivityAtMs);
        items.push({
          id: r.id,
          title: cleanTitle(r.title || r.first_user_message, r.agent_nickname || "未命名会话"),
          model: r.model || null,
          reasoningEffort: r.reasoning_effort || null,
          tokensUsed: Number(r.tokens_used || 0),
          cwd: r.cwd || null,
          rolloutPath: r.rollout_path || null,
          updatedAtMs,
          recencyAtMs,
          userActivityAtMs,
          effectiveActiveMs,
          createdAtMs: Number(r.created_at_ms || 0),
          isSubagent,
          agentNickname: r.agent_nickname || null,
          agentRole: r.agent_role || null,
          subagentCount: childCountByParent.get(r.id) || 0,
          activeSubagentCount: activeChildCountByParent.get(r.id) || 0,
        });
      }
      items.sort((a, b) => b.effectiveActiveMs - a.effectiveActiveMs);
      return items.slice(0, limit);
    } catch {
      // fallback
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  return findRecentRolloutFiles(codexHome, limit).map((file) => {
    const idMatch = path.basename(file.path).match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i);
    const id = idMatch ? idMatch[1] : path.basename(file.path, ".jsonl");
    const effectiveActiveMs = Math.max(Math.round(file.mtimeMs), userActivityMap.get(id) || 0);
    return {
      id,
      title: path.basename(file.path, ".jsonl"),
      model: null,
      reasoningEffort: null,
      tokensUsed: 0,
      cwd: null,
      rolloutPath: file.path,
      updatedAtMs: Math.round(file.mtimeMs),
      recencyAtMs: 0,
      userActivityAtMs: userActivityMap.get(id) || 0,
      effectiveActiveMs,
      createdAtMs: Math.round(file.mtimeMs),
      isSubagent: false,
      agentNickname: null,
      agentRole: null,
      subagentCount: 0,
      activeSubagentCount: 0,
    };
  });
}

function getThreadRecord(codexHome, threadId) {
  const userActivityMap = readUserActivityTimes(codexHome);
  const db = openStateDb(codexHome);
  if (db) {
    try {
      let row;
      if (threadId) {
        row = db
          .prepare(
            `SELECT id, rollout_path, title, first_user_message, model, reasoning_effort,
                    tokens_used, agent_nickname, agent_role, cwd,
                    COALESCE(updated_at_ms, updated_at * 1000) AS updated_at_ms,
                    COALESCE(created_at_ms, created_at * 1000) AS created_at_ms
             FROM threads WHERE id = ? LIMIT 1`
          )
          .get(threadId);
      } else {
        const candidates = db
          .prepare(
            `SELECT t.id, t.rollout_path, t.title, t.first_user_message, t.model, t.reasoning_effort,
                    t.tokens_used, t.agent_nickname, t.agent_role, t.cwd,
                    COALESCE(t.updated_at_ms, t.updated_at * 1000) AS updated_at_ms,
                    COALESCE(t.created_at_ms, t.created_at * 1000) AS created_at_ms,
                    COALESCE(t.recency_at_ms, t.recency_at * 1000, 0) AS recency_at_ms
             FROM threads t
             LEFT JOIN thread_spawn_edges e ON e.child_thread_id = t.id
             WHERE t.archived = 0 AND e.child_thread_id IS NULL
             ORDER BY COALESCE(t.updated_at_ms, t.updated_at * 1000) DESC
             LIMIT 40`
          )
          .all();

        let bestScore = -1;
        for (const c of candidates) {
          const score = Math.max(
            Number(c.updated_at_ms || 0),
            Number(c.recency_at_ms || 0),
            userActivityMap.get(c.id) || 0
          );
          if (score > bestScore) {
            bestScore = score;
            row = c;
          }
        }
      }
      if (row) {
        const parentRow = db
          .prepare("SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ? LIMIT 1")
          .get(row.id);
        return {
          id: row.id,
          parentThreadId: parentRow?.parent_thread_id || null,
          title: cleanTitle(row.title || row.first_user_message, row.agent_nickname || "当前会话"),
          model: row.model || null,
          reasoningEffort: row.reasoning_effort || null,
          tokensUsed: Number(row.tokens_used || 0),
          agentNickname: row.agent_nickname || null,
          agentRole: row.agent_role || null,
          cwd: row.cwd || null,
          rolloutPath: row.rollout_path || null,
          updatedAtMs: Number(row.updated_at_ms || 0),
          createdAtMs: Number(row.created_at_ms || 0),
        };
      }
    } catch {
      // fallback
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  const files = findRecentRolloutFiles(codexHome, 25);
  const matched = threadId ? files.find((f) => f.path.includes(threadId)) : files[0];
  if (!matched) return null;
  const idMatch = path.basename(matched.path).match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i);
  return {
    id: threadId || (idMatch ? idMatch[1] : path.basename(matched.path, ".jsonl")),
    parentThreadId: null,
    title: path.basename(matched.path, ".jsonl"),
    model: null,
    reasoningEffort: null,
    tokensUsed: 0,
    agentNickname: null,
    agentRole: null,
    cwd: null,
    rolloutPath: matched.path,
    updatedAtMs: Math.round(matched.mtimeMs),
    createdAtMs: Math.round(matched.mtimeMs),
  };
}

/**
 * Resolves a Codex UI draft `client-new-thread:<uuid>` identifier to its persisted
 * thread UUID via `.codex-global-state.sqlite` (`client-thread-bindings-v1`).
 */
export function resolveClientThreadBinding(codexHome, clientThreadId) {
  if (!clientThreadId || typeof clientThreadId !== "string") return null;
  const trimmed = clientThreadId.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith("client-new-thread:")) {
    const m = trimmed.match(UUID_RE);
    return m ? m[0] : null;
  }

  const dbPath = path.join(codexHome, ".codex-global-state.sqlite");
  if (!existsSync(dbPath)) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT value FROM settings WHERE key LIKE '%client-thread-bindings-v1'")
      .all();
    for (const row of rows) {
      const parsed = safeJsonParse(row?.value);
      if (!parsed || typeof parsed !== "object") continue;
      const mapped = parsed[trimmed];
      if (typeof mapped === "string") {
        const m = mapped.match(UUID_RE);
        if (m) return m[0];
      }
    }
  } catch {
    // ignore lock or unavailable global state
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
  return null;
}

/**
 * Extracts an explicit thread or clientThread ID when provided by Codex host metadata.
 * Returns null when opened via static UI without explicit thread metadata so the panel
 * tracks active conversations instead of locking onto a stale thread.
 */
export function resolveCallingThreadId({ codexHome: customHome, extra } = {}) {
  const codexHome = resolveCodexHome(customHome);
  const meta = extra?._meta && typeof extra._meta === "object" ? extra._meta : null;
  if (!meta) return null;

  const candidateKeys = ["threadId", "conversationId", "openai/threadId", "codex/threadId", "clientThreadId"];
  for (const key of candidateKeys) {
    const val = meta[key];
    if (typeof val === "string" && val.trim()) {
      if (val.startsWith("client-new-thread:")) {
        return resolveClientThreadBinding(codexHome, val) || val.trim();
      }
      const m = val.match(UUID_RE);
      if (m) return m[0];
    }
  }
  return null;
}

function parseRolloutQuickStats(rolloutPath, nowMs) {
  try {
    const content = readFileSync(rolloutPath, "utf8");
    const lines = content.split("\n");
    let lastTurnStatus = "idle";
    let startedAtMs = null;
    let durationMs = null;
    let contextPercent = null;

    for (const line of lines) {
      if (!line.trim()) continue;
      const obj = safeJsonParse(line);
      if (!obj) continue;
      const pl = obj.payload;
      if (obj.type === "event_msg" && pl && typeof pl === "object") {
        if (pl.type === "task_started") {
          lastTurnStatus = "running";
          startedAtMs = parseTimestampMs(pl.started_at) || parseTimestampMs(obj.timestamp);
          durationMs = null;
        } else if (pl.type === "task_complete") {
          lastTurnStatus = "complete";
          durationMs = typeof pl.duration_ms === "number" ? pl.duration_ms : null;
        } else if (pl.type === "turn_aborted") {
          lastTurnStatus = "stopped";
          durationMs = typeof pl.duration_ms === "number" ? pl.duration_ms : null;
        } else if (pl.type === "error" || pl.type === "task_failed") {
          lastTurnStatus = "error";
        } else if (pl.type === "token_count" && pl.info?.last_token_usage) {
          const used = Number(pl.info.last_token_usage.total_tokens || pl.info.last_token_usage.input_tokens || 0);
          const win = Number(pl.info.model_context_window || DEFAULT_CONTEXT_WINDOW);
          if (win > 0) contextPercent = Number(clamp((used / win) * 100, 0, 100).toFixed(1));
        }
      }
    }

    if (lastTurnStatus === "running" && startedAtMs) {
      durationMs = Math.max(0, nowMs - startedAtMs);
    }

    return { lastTurnStatus, durationMs, contextPercent };
  } catch {
    return null;
  }
}

function getSubagentTree(codexHome, rootThreadId, nowMs) {
  const db = openStateDb(codexHome);
  if (!db) {
    return { items: [], activeCount: 0, idleCount: 0, completedCount: 0, stoppedCount: 0, totalCount: 0 };
  }

  try {
    const edgesStmt = db.prepare(
      `SELECT e.parent_thread_id, e.child_thread_id, e.status,
              t.title, t.first_user_message, t.model, t.reasoning_effort,
              t.tokens_used, t.agent_nickname, t.agent_role, t.rollout_path,
              COALESCE(t.updated_at_ms, t.updated_at * 1000) AS updated_at_ms,
              COALESCE(t.created_at_ms, t.created_at * 1000) AS created_at_ms
       FROM thread_spawn_edges e
       LEFT JOIN threads t ON t.id = e.child_thread_id
       WHERE e.parent_thread_id = ?
       ORDER BY COALESCE(t.created_at_ms, t.created_at * 1000) ASC`
    );

    const visited = new Set([rootThreadId]);
    const queue = [{ parentId: rootThreadId, depth: 0 }];
    const items = [];

    while (queue.length > 0 && items.length < 30) {
      const { parentId, depth } = queue.shift();
      if (depth > 2) continue;
      const rows = edgesStmt.all(parentId);
      for (const row of rows) {
        if (visited.has(row.child_thread_id)) continue;
        visited.add(row.child_thread_id);

        let contextPercent = null;
        let durationMs = null;
        let resolvedStatus = row.status === "open" ? "running" : "complete";
        if (row.rollout_path && existsSync(row.rollout_path)) {
          const quick = parseRolloutQuickStats(row.rollout_path, nowMs);
          if (quick) {
            contextPercent = quick.contextPercent;
            durationMs = quick.durationMs;
            if (quick.lastTurnStatus === "complete" && resolvedStatus === "running") {
              resolvedStatus = "idle";
            } else if (quick.lastTurnStatus === "stopped") {
              resolvedStatus = "stopped";
            }
          }
        }

        items.push({
          id: row.child_thread_id,
          parentId: row.parent_thread_id,
          depth,
          edgeStatus: row.status,
          status: resolvedStatus,
          nickname: row.agent_nickname || null,
          role: row.agent_role || null,
          label: row.agent_nickname || row.agent_role || cleanTitle(row.title || row.first_user_message, "子智能体"),
          title: cleanTitle(row.title || row.first_user_message, row.agent_nickname || "子智能体"),
          model: row.model || null,
          reasoningEffort: row.reasoning_effort || null,
          tokensUsed: Number(row.tokens_used || 0),
          contextPercent,
          durationMs,
          updatedAtMs: Number(row.updated_at_ms || 0),
        });

        queue.push({ parentId: row.child_thread_id, depth: depth + 1 });
      }
    }

    return {
      items,
      activeCount: items.filter((i) => i.status === "running").length,
      idleCount: items.filter((i) => i.status === "idle").length,
      completedCount: items.filter((i) => i.status === "complete").length,
      stoppedCount: items.filter((i) => i.status === "stopped").length,
      totalCount: items.length,
    };
  } catch {
    return { items: [], activeCount: 0, idleCount: 0, completedCount: 0, stoppedCount: 0, totalCount: 0 };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

function parsePlanFromToolCall(payload) {
  let args = payload.arguments ?? payload.input ?? null;
  if (typeof args === "string") args = safeJsonParse(args);
  if (!args || typeof args !== "object") return null;
  const rawPlan = Array.isArray(args.plan) ? args.plan : Array.isArray(args.steps) ? args.steps : null;
  if (!rawPlan || rawPlan.length === 0) return null;

  const steps = rawPlan
    .map((entry, idx) => {
      if (!entry || typeof entry !== "object") return null;
      const title = String(entry.step ?? entry.title ?? entry.content ?? `步骤 ${idx + 1}`).trim();
      const rawStatus = String(entry.status ?? "pending").toLowerCase();
      let status = "pending";
      if (rawStatus === "completed" || rawStatus === "done" || rawStatus === "complete") status = "complete";
      else if (rawStatus === "in_progress" || rawStatus === "running" || rawStatus === "active") status = "running";
      else if (rawStatus === "failed" || rawStatus === "error") status = "failed";
      else if (rawStatus === "skipped") status = "skipped";
      return { title, status };
    })
    .filter(Boolean);

  if (!steps.length) return null;
  return {
    explanation: typeof args.explanation === "string" ? args.explanation.trim() : null,
    steps,
  };
}

function normalizeRateLimits(rawRateLimits, capturedAtMs, nowMs) {
  if (!rawRateLimits || typeof rawRateLimits !== "object") return null;
  const parseWindow = (win, fallbackMinutes) => {
    if (!win || typeof win !== "object") return null;
    const usedPercent = clamp(Number(win.used_percent ?? 0), 0, 100);
    const windowMinutes = Number(win.window_minutes || fallbackMinutes);
    const resetsAtMs = parseTimestampMs(win.resets_at);
    const expired = resetsAtMs ? nowMs >= resetsAtMs : false;
    const effectiveUsed = expired ? 0 : usedPercent;
    return {
      usedPercent: Number(effectiveUsed.toFixed(1)),
      remainingPercent: Number(clamp(100 - effectiveUsed, 0, 100).toFixed(1)),
      rawUsedPercent: Number(usedPercent.toFixed(1)),
      windowMinutes,
      resetsAtMs,
      expired,
    };
  };

  const primary = parseWindow(rawRateLimits.primary, 300);
  const secondary = parseWindow(rawRateLimits.secondary, 10080);
  if (!primary && !secondary) return null;

  return {
    limitId: rawRateLimits.limit_id || "codex",
    limitName: rawRateLimits.limit_name || "Codex",
    primary5h: primary,
    secondaryWeekly: secondary,
    credits: rawRateLimits.credits || null,
    capturedAtMs,
  };
}

export function parseRolloutFile(rolloutPath, nowMs = Date.now()) {
  if (!rolloutPath || !existsSync(rolloutPath)) return null;

  let content;
  try {
    content = readFileSync(rolloutPath, "utf8");
  } catch {
    return null;
  }

  let fileMtimeMs = nowMs;
  try {
    fileMtimeMs = statSync(rolloutPath).mtimeMs;
  } catch {
    // ignore
  }

  const lines = content.split("\n");
  let sessionMeta = null;
  let modelFromContext = null;
  let explicitPlan = null;
  let latestContext = null;
  let latestTotalUsage = null;
  let latestRateLimits = null;
  let pendingUserPromptChars = 0;

  const turns = [];
  let activeTurn = null;
  const speedSamples = [];

  let prevUsageRecordTs = null;
  let prevTokenCountTs = null;
  let prevTotalOutput = null;

  const ensureTurn = (turnId, fallbackTsMs) => {
    if (activeTurn && (!turnId || activeTurn.turnId === turnId)) return activeTurn;
    const existing = turnId ? turns.find((t) => t.turnId === turnId) : null;
    if (existing) {
      activeTurn = existing;
      return existing;
    }
    const ts = fallbackTsMs || nowMs;
    const created = {
      turnId: turnId || `turn-${turns.length + 1}`,
      model: modelFromContext || null,
      promptChars: pendingUserPromptChars,
      status: "running",
      startedAtMs: ts,
      completedAtMs: null,
      durationMs: null,
      ttftMs: null,
      modelContextWindow: DEFAULT_CONTEXT_WINDOW,
      toolCalls: 0,
      toolEvents: [],
      pendingToolsById: new Map(),
      reasoningSteps: [],
      lastSignal: "waiting-model", // waiting-model | reasoning | tool | composing | approval | retrying
      lastActivityAtMs: ts,
      lastStepTransitionAtMs: ts,
      retryCount: 0,
      lastErrorText: "",
      lastToolName: null,
      lastToolSummary: null,
      outputTokens: 0,
      reasoningTokens: 0,
      turnOutputStart: null,
    };
    pendingUserPromptChars = 0;
    turns.push(created);
    activeTurn = created;
    return created;
  };

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const obj = safeJsonParse(rawLine);
    if (!obj || typeof obj !== "object") continue;

    const eventTsMs = parseTimestampMs(obj.timestamp);
    const pl = obj.payload && typeof obj.payload === "object" ? obj.payload : {};

    if (obj.type === "session_meta") {
      sessionMeta = {
        id: pl.id || pl.session_id || null,
        cwd: pl.cwd || null,
        cliVersion: pl.cli_version || null,
        originator: pl.originator || null,
        modelProvider: pl.model_provider || null,
        startedAtMs: parseTimestampMs(pl.timestamp) || eventTsMs,
      };
      continue;
    }

    if (obj.type === "turn_context") {
      if (pl.model) {
        modelFromContext = pl.model;
        if (activeTurn && !activeTurn.model) activeTurn.model = pl.model;
      }
      continue;
    }

    if (obj.type === "token_usage_record") {
      const usage = pl.usage;
      if (usage && typeof usage === "object") {
        const outTok = Number(usage.output_tokens || 0);
        const reasonTok = Number(usage.reasoning_output_tokens || 0);
        if (activeTurn) {
          activeTurn.outputTokens += outTok;
          activeTurn.reasoningTokens += reasonTok;
          if (eventTsMs) activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, eventTsMs);
        }
        if (eventTsMs && prevUsageRecordTs && outTok > 0) {
          const deltaSec = (eventTsMs - prevUsageRecordTs) / 1000;
          if (deltaSec >= 0.4 && deltaSec <= 180) {
            const tokPerSec = outTok / deltaSec;
            if (tokPerSec >= 0.5 && tokPerSec <= 400) {
              speedSamples.push({
                tsMs: eventTsMs,
                tokPerSec: Number(tokPerSec.toFixed(1)),
                tokens: outTok,
                source: "request",
              });
            }
          }
        }
        if (eventTsMs) prevUsageRecordTs = eventTsMs;
      }
      continue;
    }

    if (obj.type === "response_item") {
      if (pl.type === "message" && pl.role === "user") {
        const chars = extractUserPromptChars(pl.content);
        if (chars > 0) {
          pendingUserPromptChars = chars;
          if (activeTurn && activeTurn.status === "running" && activeTurn.promptChars === 0) {
            activeTurn.promptChars = chars;
          }
        }
      } else if (pl.type === "function_call" || pl.type === "custom_tool_call") {
        const toolName = String(pl.name || "tool");
        const callId = String(pl.call_id || pl.id || `call-${(activeTurn?.toolCalls || 0) + 1}`);
        const summary = extractToolSummary(toolName, pl.arguments ?? pl.input);
        const turn = ensureTurn(activeTurn?.turnId, eventTsMs);
        const ts = eventTsMs || nowMs;
        turn.toolCalls += 1;
        turn.lastSignal = "tool";
        turn.lastToolName = toolName;
        turn.lastToolSummary = summary;
        turn.lastActivityAtMs = Math.max(turn.lastActivityAtMs, ts);
        turn.lastStepTransitionAtMs = ts;

        const record = {
          callId,
          name: toolName,
          summary,
          status: "running",
          orbMode: classifyToolOrbMode(toolName, summary),
          startedAtMs: ts,
          completedAtMs: null,
          durationMs: null,
        };
        turn.toolEvents.push(record);
        turn.pendingToolsById.set(callId, record);

        if (toolName === "update_plan" || toolName === "todo_write" || toolName === "update_steps") {
          const parsed = parsePlanFromToolCall(pl);
          if (parsed) explicitPlan = parsed;
        }
      } else if (pl.type === "function_call_output" || pl.type === "custom_tool_call_output") {
        if (activeTurn) {
          const ts = eventTsMs || nowMs;
          const callId = String(pl.call_id || pl.id || "");
          const pending =
            (callId && activeTurn.pendingToolsById.get(callId)) ||
            [...activeTurn.pendingToolsById.values()].at(-1) ||
            null;
          if (pending) {
            pending.status = "complete";
            pending.completedAtMs = ts;
            pending.durationMs = Math.max(0, ts - pending.startedAtMs);
            activeTurn.pendingToolsById.delete(pending.callId);
          }
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, ts);
          if (activeTurn.pendingToolsById.size === 0) {
            activeTurn.lastSignal = "waiting-model";
            activeTurn.lastStepTransitionAtMs = ts;
          }
        }
      } else if (pl.type === "reasoning") {
        if (activeTurn) {
          const ts = eventTsMs || nowMs;
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, ts);
          if (activeTurn.pendingToolsById.size === 0) {
            if (activeTurn.lastSignal !== "reasoning") {
              activeTurn.lastStepTransitionAtMs = ts;
            }
            activeTurn.lastSignal = "reasoning";
          }
        }
      } else if (pl.type === "message" && pl.role === "assistant") {
        if (activeTurn) {
          const ts = eventTsMs || nowMs;
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, ts);
          if (activeTurn.pendingToolsById.size === 0) {
            if (activeTurn.lastSignal !== "composing") {
              activeTurn.lastStepTransitionAtMs = ts;
            }
            activeTurn.lastSignal = "composing";
          }
        }
      }
      continue;
    }

    if (obj.type === "event_msg") {
      if (pl.type === "task_started") {
        const startedAtMs = parseTimestampMs(pl.started_at) || eventTsMs || nowMs;
        const turn = ensureTurn(pl.turn_id, startedAtMs);
        turn.startedAtMs = startedAtMs;
        turn.status = "running";
        turn.lastSignal = "waiting-model";
        turn.lastActivityAtMs = Math.max(turn.lastActivityAtMs, startedAtMs);
        turn.lastStepTransitionAtMs = startedAtMs;
        if (typeof pl.model_context_window === "number") {
          turn.modelContextWindow = pl.model_context_window;
        }
        prevUsageRecordTs = startedAtMs;
        continue;
      }

      if (pl.type === "approval_requested" || pl.type === "permission_request" || pl.type === "exec_approval_request") {
        if (activeTurn) {
          const ts = eventTsMs || nowMs;
          activeTurn.lastSignal = "approval";
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, ts);
          activeTurn.lastStepTransitionAtMs = ts;
        }
        continue;
      }

      if (pl.type === "stream_error" || pl.type === "retry") {
        if (activeTurn) {
          const ts = eventTsMs || nowMs;
          activeTurn.lastSignal = "retrying";
          activeTurn.retryCount += 1;
          activeTurn.lastErrorText = String(pl.message || pl.error || "").trim();
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, ts);
          activeTurn.lastStepTransitionAtMs = ts;
        }
        continue;
      }

      if (pl.type === "error" || pl.type === "task_failed") {
        const ts = eventTsMs || nowMs;
        const turn = ensureTurn(pl.turn_id || activeTurn?.turnId, ts);
        turn.status = "error";
        turn.completedAtMs = ts;
        turn.durationMs = Math.max(0, ts - turn.startedAtMs);
        turn.lastErrorText = String(pl.message || pl.error || "").trim();
        continue;
      }

      if (pl.type === "plan_update") {
        const parsed = parsePlanFromToolCall(pl);
        if (parsed) explicitPlan = parsed;
        continue;
      }

      if (pl.type === "item_completed") {
        const item = pl.item;
        if (item && typeof item === "object") {
          const ts = eventTsMs || nowMs;
          const turn = ensureTurn(pl.turn_id || activeTurn?.turnId, ts);
          turn.lastActivityAtMs = Math.max(turn.lastActivityAtMs, ts);
          if (item.type === "Reasoning") {
            if (turn.pendingToolsById.size === 0) {
              if (turn.lastSignal !== "reasoning") {
                turn.lastStepTransitionAtMs = ts;
              }
              turn.lastSignal = "reasoning";
            }
            const title = cleanReasoningTitle(item.summary_text);
            if (title && !turn.reasoningSteps.some((s) => s.title === title)) {
              turn.reasoningSteps.push({
                title,
                status: "complete",
                startedAtMs: parseTimestampMs(pl.started_at_ms),
                completedAtMs: parseTimestampMs(pl.completed_at_ms) || ts,
              });
            }
          } else if (item.type === "AgentMessage") {
            if (turn.pendingToolsById.size === 0) {
              turn.lastSignal = "composing";
              turn.lastStepTransitionAtMs = ts;
            }
          }
        }
        continue;
      }

      if (pl.type === "token_count") {
        if (activeTurn && eventTsMs) {
          activeTurn.lastActivityAtMs = Math.max(activeTurn.lastActivityAtMs, eventTsMs);
        }
        if (pl.rate_limits) {
          const rl = normalizeRateLimits(pl.rate_limits, eventTsMs || fileMtimeMs, nowMs);
          if (rl) latestRateLimits = rl;
        }

        const info = pl.info;
        if (info && typeof info === "object") {
          const last = info.last_token_usage || {};
          const total = info.total_token_usage || {};
          const contextWindow = Number(
            info.model_context_window || activeTurn?.modelContextWindow || DEFAULT_CONTEXT_WINDOW
          );

          const inputTokens = Number(last.input_tokens || 0);
          const cachedInputTokens = Number(last.cached_input_tokens || 0);
          const cacheWriteTokens = Number(last.cache_write_input_tokens || 0);
          const outputTokens = Number(last.output_tokens || 0);
          const reasoningOutputTokens = Number(last.reasoning_output_tokens || 0);
          const usedTokens = Number(last.total_tokens || inputTokens + outputTokens);
          const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens);
          const fillPercent = contextWindow > 0 ? clamp((usedTokens / contextWindow) * 100, 0, 100) : 0;
          const cacheHitRate = inputTokens > 0 ? clamp((cachedInputTokens / inputTokens) * 100, 0, 100) : 0;

          latestContext = {
            usedTokens,
            contextWindow,
            fillPercent: Number(fillPercent.toFixed(1)),
            inputTokens,
            cachedInputTokens,
            uncachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            reasoningOutputTokens,
            cacheHitRate: Number(cacheHitRate.toFixed(1)),
            capturedAtMs: eventTsMs || fileMtimeMs,
          };

          const totalOut = Number(total.output_tokens || 0);
          latestTotalUsage = {
            inputTokens: Number(total.input_tokens || 0),
            cachedInputTokens: Number(total.cached_input_tokens || 0),
            outputTokens: totalOut,
            reasoningOutputTokens: Number(total.reasoning_output_tokens || 0),
            totalTokens: Number(total.total_tokens || 0),
          };

          if (activeTurn && activeTurn.turnOutputStart === null) {
            activeTurn.turnOutputStart = Math.max(0, totalOut - outputTokens);
          }

          if (eventTsMs && prevTokenCountTs && prevTotalOutput !== null) {
            const deltaOut = totalOut - prevTotalOutput;
            const deltaSec = (eventTsMs - prevTokenCountTs) / 1000;
            if (deltaOut > 0 && deltaSec >= 0.5 && deltaSec <= 180) {
              const rate = deltaOut / deltaSec;
              if (rate >= 0.5 && rate <= 400) {
                speedSamples.push({
                  tsMs: eventTsMs,
                  tokPerSec: Number(rate.toFixed(1)),
                  tokens: deltaOut,
                  source: "stream",
                });
              }
            }
          }
          if (eventTsMs) {
            prevTokenCountTs = eventTsMs;
            prevTotalOutput = totalOut;
          }
        }
        continue;
      }

      if (pl.type === "task_complete" || pl.type === "turn_aborted") {
        const ts = parseTimestampMs(pl.completed_at) || eventTsMs || nowMs;
        const turn = ensureTurn(pl.turn_id || activeTurn?.turnId, ts);
        turn.status = pl.type === "task_complete" ? "complete" : "stopped";
        turn.completedAtMs = ts;
        turn.durationMs =
          typeof pl.duration_ms === "number" ? pl.duration_ms : Math.max(0, ts - turn.startedAtMs);
        if (typeof pl.time_to_first_token_ms === "number") {
          turn.ttftMs = pl.time_to_first_token_ms;
        }
        for (const pending of turn.pendingToolsById.values()) {
          pending.status = turn.status === "complete" ? "complete" : "stopped";
          pending.completedAtMs = turn.completedAtMs;
          pending.durationMs = Math.max(0, pending.completedAtMs - pending.startedAtMs);
        }
        turn.pendingToolsById.clear();

        let turnOut = turn.outputTokens;
        if (turnOut <= 0 && latestTotalUsage && turn.turnOutputStart !== null) {
          turnOut = Math.max(0, latestTotalUsage.outputTokens - turn.turnOutputStart);
        }
        if (turnOut > 0 && turn.durationMs > 500) {
          const genMs =
            turn.ttftMs && turn.durationMs > turn.ttftMs + 400 ? turn.durationMs - turn.ttftMs : turn.durationMs;
          const rate = turnOut / (genMs / 1000);
          if (rate >= 0.5 && rate <= 400) {
            speedSamples.push({
              tsMs: turn.completedAtMs,
              tokPerSec: Number(rate.toFixed(1)),
              tokens: turnOut,
              source: "turn",
            });
          }
        }
        continue;
      }
    }
  }

  return {
    rolloutPath,
    fileMtimeMs,
    sessionMeta,
    modelFromContext,
    turns,
    explicitPlan,
    latestContext,
    latestTotalUsage,
    latestRateLimits,
    speedSamples,
  };
}

function getHistoricalBaseline(codexHome, nowMs) {
  if (
    baselineCache.data &&
    baselineCache.codexHome === codexHome &&
    nowMs - baselineCache.at < BASELINE_CACHE_TTL_MS
  ) {
    return baselineCache.data;
  }

  const files = findRecentRolloutFiles(codexHome, 20);
  const completedTurns = [];
  const perToolDurations = [];

  for (const file of files) {
    const parsed = parseRolloutFile(file.path, nowMs);
    if (!parsed) continue;
    for (const turn of parsed.turns) {
      if (turn.status !== "complete" || !turn.durationMs || turn.durationMs < 1_000 || turn.durationMs > 3_600_000) {
        continue;
      }
      completedTurns.push({
        model: turn.model || parsed.modelFromContext || "",
        promptBucket: getPromptBucket(turn.promptChars),
        toolCalls: turn.toolCalls,
        durationMs: turn.durationMs,
        ttftMs: turn.ttftMs,
      });
      if (turn.toolCalls >= 2) {
        perToolDurations.push(turn.durationMs / turn.toolCalls);
      }
    }
  }

  const allDurations = completedTurns.map((t) => t.durationMs);
  const data = {
    completedTurns,
    allMedianMs: median(allDurations) ?? 45_000,
    msPerTool: median(perToolDurations) ?? 12_000,
    sampleCount: completedTurns.length,
  };

  baselineCache = { at: nowMs, codexHome, data };
  return data;
}

function selectPriorDurations(baseline, model, promptBucket) {
  const turns = Array.isArray(baseline?.completedTurns) ? baseline.completedTurns : [];
  if (model) {
    const byModelBucket = turns.filter((t) => t.model === model && t.promptBucket === promptBucket).map((t) => t.durationMs);
    if (byModelBucket.length >= 3) return { durations: byModelBucket, scope: `${model} 同类提示` };
  }
  const byBucket = turns.filter((t) => t.promptBucket === promptBucket).map((t) => t.durationMs);
  if (byBucket.length >= 3) return { durations: byBucket, scope: `${promptBucket === "short" ? "短" : promptBucket === "medium" ? "中" : "长"}提示历史` };

  const all = turns.map((t) => t.durationMs);
  if (all.length >= 2) return { durations: all, scope: `近 ${all.length} 轮历史` };

  const defaultPrior = promptBucket === "short" ? 18_000 : promptBucket === "medium" ? 55_000 : 150_000;
  return { durations: [defaultPrior, Math.round(defaultPrior * 1.45)], scope: "默认经验基线" };
}

function findLatestQuotaFallback(codexHome, nowMs) {
  if (quotaCache.data && quotaCache.codexHome === codexHome && nowMs - quotaCache.at < QUOTA_CACHE_TTL_MS) {
    return quotaCache.data;
  }

  const files = findRecentRolloutFiles(codexHome, 20);
  let best = null;
  for (const file of files) {
    try {
      const text = readFileSync(file.path, "utf8");
      if (!text.includes('"rate_limits"')) continue;
      const lines = text.split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits"')) continue;
        const obj = safeJsonParse(lines[i]);
        const rl = obj?.payload?.rate_limits;
        if (rl) {
          const capturedAtMs = parseTimestampMs(obj.timestamp) || file.mtimeMs;
          const normalized = normalizeRateLimits(rl, capturedAtMs, nowMs);
          if (normalized && (!best || normalized.capturedAtMs > best.capturedAtMs)) {
            best = { ...normalized, sourcePath: file.path };
          }
          break;
        }
      }
    } catch {
      // ignore
    }
  }

  quotaCache = { at: nowMs, codexHome, data: best };
  return best;
}

export function resolveOrbState({ status, latestTurn, activeSubagentsCount = 0, nowMs = Date.now() }) {
  if (status === "error") {
    return {
      orbMode: "error",
      phase: "error",
      phaseDetail: "",
      phaseStartedAtMs: latestTurn?.completedAtMs || nowMs,
      phaseElapsedMs: 0,
      headline: "执行出错",
      subHeadline: latestTurn?.lastErrorText || "",
      isWarning: false,
    };
  }
  if (status === "complete") {
    return {
      orbMode: "complete",
      phase: "complete",
      phaseDetail: "",
      phaseStartedAtMs: latestTurn?.completedAtMs || nowMs,
      phaseElapsedMs: 0,
      headline: "已完成",
      subHeadline: "",
      isWarning: false,
    };
  }
  if (status === "stopped") {
    return {
      orbMode: "stopped",
      phase: "stopped",
      phaseDetail: "",
      phaseStartedAtMs: latestTurn?.completedAtMs || nowMs,
      phaseElapsedMs: 0,
      headline: "已停止",
      subHeadline: "",
      isWarning: false,
    };
  }
  if (status !== "running" || !latestTurn) {
    return {
      orbMode: "idle",
      phase: "idle",
      phaseDetail: "",
      phaseStartedAtMs: nowMs,
      phaseElapsedMs: 0,
      headline: "等待任务",
      subHeadline: "",
      isWarning: false,
    };
  }

  const activeTools = [...(latestTurn.pendingToolsById?.values?.() || [])];
  if (activeTools.length > 0) {
    const active = activeTools[activeTools.length - 1];
    const mode = active.orbMode || classifyToolOrbMode(active.name, active.summary);
    const phaseStartedAtMs = active.startedAtMs || latestTurn.lastStepTransitionAtMs || latestTurn.startedAtMs;
    const phaseElapsedMs = Math.max(0, nowMs - phaseStartedAtMs);
    const headline =
      mode === "searching"
        ? `正在检索：${active.name}`
        : mode === "connecting"
          ? `正在协作：${active.name}`
          : `正在执行：${active.name}`;
    return {
      orbMode: mode,
      phase: "tool",
      phaseDetail: active.name,
      phaseStartedAtMs,
      phaseElapsedMs,
      headline,
      subHeadline: "",
      isWarning: false,
    };
  }

  const phaseStartedAtMs = latestTurn.lastStepTransitionAtMs || latestTurn.startedAtMs;
  const phaseElapsedMs = Math.max(0, nowMs - phaseStartedAtMs);
  const waitSec = Math.floor(phaseElapsedMs / 1000);
  const silentMs = Math.max(0, nowMs - (latestTurn.lastActivityAtMs || latestTurn.startedAtMs));

  if (latestTurn.lastSignal === "approval") {
    return {
      orbMode: "breathing",
      phase: "waiting",
      phaseDetail: latestTurn.lastToolName || "",
      phaseStartedAtMs,
      phaseElapsedMs,
      headline: latestTurn.lastToolName ? `等待操作确认：${latestTurn.lastToolName}` : "等待操作确认",
      subHeadline: "",
      isWarning: true,
    };
  }
  if (latestTurn.lastSignal === "retrying") {
    return {
      orbMode: "connecting",
      phase: "retrying",
      phaseDetail: "",
      phaseStartedAtMs,
      phaseElapsedMs,
      headline: latestTurn.retryCount > 1 ? `正在重试（第 ${latestTurn.retryCount} 次）` : "正在重试",
      subHeadline: latestTurn.lastErrorText || "",
      isWarning: true,
    };
  }
  if (activeSubagentsCount > 0) {
    return {
      orbMode: "connecting",
      phase: "subagent",
      phaseDetail: String(activeSubagentsCount),
      phaseStartedAtMs,
      phaseElapsedMs,
      headline: activeSubagentsCount > 1 ? `子智能体运行中（${activeSubagentsCount} 个）` : "子智能体运行中",
      subHeadline: "",
      isWarning: false,
    };
  }
  if (latestTurn.lastSignal === "composing") {
    const isStall = silentMs >= STALL_WARN_MS;
    return {
      orbMode: "composing",
      phase: "streaming",
      phaseDetail: "",
      phaseStartedAtMs,
      phaseElapsedMs,
      headline: "正在生成回复",
      subHeadline: isStall ? `疑似静默断流 (${formatMinSec(silentMs)})` : "",
      isWarning: isStall,
    };
  }
  if (latestTurn.lastSignal === "reasoning") {
    const isStall = silentMs >= STALL_WARN_MS;
    return {
      orbMode: "solving",
      phase: "thinking",
      phaseDetail: "thinking",
      phaseStartedAtMs,
      phaseElapsedMs,
      headline: waitSec >= 3 ? `正在思考 (${waitSec}s)` : "正在思考",
      subHeadline: isStall ? `疑似静默断流 (${formatMinSec(silentMs)})` : "",
      isWarning: isStall,
    };
  }

  const isStall = silentMs >= STALL_WARN_MS;
  return {
    orbMode: "connecting",
    phase: "thinking",
    phaseDetail: "waiting-model",
    phaseStartedAtMs,
    phaseElapsedMs,
    headline: waitSec >= 3 ? `等待模型响应 (${waitSec}s)` : "等待模型响应",
    subHeadline: isStall ? `疑似静默断流 (${formatMinSec(silentMs)})` : "",
    isWarning: isStall,
  };
}

export function computeTaskProgressAndEta({
  turns,
  explicitPlan,
  baseline,
  nowMs,
  fileMtimeMs,
  activeSubagentsCount = 0,
  threadModel = null,
}) {
  const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  if (!latestTurn) {
    return {
      turnId: null,
      status: "idle",
      orbMode: "idle",
      phase: "idle",
      phaseDetail: "",
      phaseStartedAtMs: nowMs,
      phaseElapsedMs: 0,
      headline: "等待任务",
      subHeadline: "",
      isWarning: false,
      progressPercent: 0,
      completedSteps: 0,
      totalSteps: 0,
      elapsedMs: 0,
      etaMs: null,
      estimatedTotalMs: null,
      etaConfidence: "none",
      etaBasis: "暂无活跃任务",
      ttftMs: null,
      toolCalls: 0,
      recentTools: [],
      runningTools: [],
      turnCount: 0,
      steps: [],
      stepsSource: "none",
    };
  }

  let status = latestTurn.status;
  if (status === "running" && nowMs - fileMtimeMs > 30 * 60 * 1000) {
    status = "idle";
  }

  const elapsedMs =
    status === "running"
      ? Math.max(0, nowMs - latestTurn.startedAtMs)
      : latestTurn.durationMs ?? Math.max(0, (latestTurn.completedAtMs || fileMtimeMs) - latestTurn.startedAtMs);

  const runningTools = [...(latestTurn.pendingToolsById?.values?.() || [])].map((t) => ({
    name: t.name,
    summary: t.summary,
    status: "running",
    durationMs: Math.max(0, nowMs - t.startedAtMs),
  }));

  const recentTools = (latestTurn.toolEvents || []).slice(-30).map((t) => ({
    name: t.name,
    summary: t.summary,
    status: t.status,
    durationMs: t.status === "running" ? Math.max(0, nowMs - t.startedAtMs) : t.durationMs,
  }));

  let steps = [];
  let stepsSource = "none";
  if (explicitPlan && explicitPlan.steps.length > 0) {
    steps = explicitPlan.steps;
    stepsSource = "plan";
  } else if (latestTurn.reasoningSteps.length > 0) {
    steps = latestTurn.reasoningSteps.slice(-8).map((s, idx, arr) => ({
      title: s.title,
      status: status === "running" && idx === arr.length - 1 ? "running" : "complete",
    }));
    stepsSource = "reasoning";
  }

  const orbState = resolveOrbState({ status, latestTurn, activeSubagentsCount, nowMs });

  if (status === "complete") {
    const finalSteps = steps.map((s) => ({ ...s, status: s.status === "running" ? "complete" : s.status }));
    const done = finalSteps.filter((s) => s.status === "complete" || s.status === "skipped").length;
    return {
      turnId: latestTurn.turnId,
      status: "complete",
      ...orbState,
      progressPercent: 100,
      completedSteps: done,
      totalSteps: finalSteps.length,
      elapsedMs,
      etaMs: 0,
      estimatedTotalMs: elapsedMs,
      etaConfidence: "exact",
      etaBasis: "当前轮次已完成",
      ttftMs: latestTurn.ttftMs,
      toolCalls: latestTurn.toolCalls,
      recentTools,
      runningTools: [],
      turnCount: turns.length,
      steps: finalSteps,
      stepsSource,
    };
  }

  if (status === "stopped" || status === "error" || status === "idle") {
    const done = steps.filter((s) => s.status === "complete" || s.status === "skipped").length;
    const pct = status === "idle" ? 0 : steps.length > 0 ? Math.round((done / steps.length) * 100) : 0;
    return {
      turnId: latestTurn.turnId,
      status,
      ...orbState,
      progressPercent: pct,
      completedSteps: status === "idle" ? 0 : done,
      totalSteps: steps.length,
      elapsedMs,
      etaMs: null,
      estimatedTotalMs: null,
      etaConfidence: "none",
      etaBasis: status === "error" ? "任务执行报错" : status === "stopped" ? "任务已中断" : "最近 30 分钟无新事件",
      ttftMs: latestTurn.ttftMs,
      toolCalls: latestTurn.toolCalls,
      recentTools,
      runningTools: [],
      turnCount: turns.length,
      steps,
      stepsSource,
    };
  }

  // Empirical Conditional Survival & Velocity ETA for running turns
  const completedSteps = steps.filter((s) => s.status === "complete" || s.status === "skipped").length;
  const runningSteps = steps.filter((s) => s.status === "running").length;
  const promptBucket = getPromptBucket(latestTurn.promptChars);
  const modelName = latestTurn.model || threadModel || "";
  const { durations, scope } = selectPriorDurations(baseline, modelName, promptBucket);
  const priorMedianMs = median(durations) ?? 45_000;
  const priorP85Ms = percentile(durations, 0.85) ?? Math.round(priorMedianMs * 1.45);
  const msPerTool = baseline?.msPerTool ?? 12_000;

  let etaMs;
  let estimatedTotalMs;
  let etaConfidence;
  let etaBasis;

  if (orbState.phase === "streaming") {
    etaMs = clamp(Math.round((priorMedianMs - elapsedMs) * 0.35), 4_000, 18_000);
    estimatedTotalMs = elapsedMs + etaMs;
    etaConfidence = "high";
    etaBasis = "正在流式输出最终回复";
  } else if (stepsSource === "plan" && steps.length > 0) {
    const effectiveDone = completedSteps + runningSteps * 0.45;
    const alpha = 1 / (1 + 2 * completedSteps);
    const stepProjTotal = effectiveDone >= 0.35 ? (elapsedMs / effectiveDone) * steps.length : priorMedianMs;
    estimatedTotalMs = Math.round(alpha * Math.max(priorMedianMs, elapsedMs + 8_000) + (1 - alpha) * stepProjTotal);
    etaMs = Math.max(3_000, estimatedTotalMs - elapsedMs);
    etaConfidence = completedSteps >= 1 ? "high" : "medium";
    etaBasis = `按计划步骤 (${completedSteps}/${steps.length}) 与 ${scope} 推算`;
  } else {
    const activeToolDur = runningTools.length > 0 ? runningTools[runningTools.length - 1].durationMs : 0;
    const activeToolRemMs = runningTools.length > 0 ? Math.max(2_000, msPerTool - activeToolDur) : 0;
    const survivors = durations.filter((d) => d > elapsedMs + activeToolRemMs * 0.5);
    if (survivors.length >= 2) {
      estimatedTotalMs = Math.round(median(survivors));
      etaConfidence = "medium";
      etaBasis = `基于 ${scope} 条件剩余时长推算`;
    } else {
      estimatedTotalMs = Math.round(
        Math.max(priorP85Ms, elapsedMs + Math.max(8_000, elapsedMs * 0.25) + activeToolRemMs)
      );
      etaConfidence = durations.length >= 3 ? "medium" : "low";
      etaBasis = `基于 ${scope} 与当前阶段动态推算`;
    }
    etaMs = Math.max(3_000, estimatedTotalMs - elapsedMs);
  }

  let progressPercent;
  if (stepsSource === "plan" && steps.length > 0) {
    const stepUnits = completedSteps + (completedSteps === 0 && runningSteps > 0 ? 0.35 : 0);
    progressPercent = clamp(Math.round((stepUnits / steps.length) * 100), 0, 95);
  } else {
    progressPercent = clamp(Math.round((elapsedMs / Math.max(1, elapsedMs + etaMs)) * 100), 4, 95);
  }

  return {
    turnId: latestTurn.turnId,
    status: "running",
    ...orbState,
    progressPercent,
    completedSteps,
    totalSteps: steps.length,
    elapsedMs,
    etaMs,
    estimatedTotalMs,
    etaConfidence,
    etaBasis,
    ttftMs: latestTurn.ttftMs,
    toolCalls: latestTurn.toolCalls,
    recentTools,
    runningTools,
    turnCount: turns.length,
    steps,
    stepsSource,
  };
}

function summarizeSpeed(speedSamples, latestTurn) {
  const recent = speedSamples.slice(-16);
  const rates = recent.map((s) => s.tokPerSec);
  return {
    currentTokPerSec: recent.length > 0 ? recent[recent.length - 1].tokPerSec : null,
    avgTokPerSec: rates.length > 0 ? Number((rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(1)) : null,
    peakTokPerSec: rates.length > 0 ? Number(Math.max(...rates).toFixed(1)) : null,
    ttftMs: latestTurn?.ttftMs ?? null,
    sampleCount: speedSamples.length,
    sparkline: recent.map((s) => s.tokPerSec),
  };
}

export function buildOverviewSnapshot({
  codexHome: customHome,
  threadId,
  clientThreadId,
  includeRecentThreads = true,
  nowMs = Date.now(),
} = {}) {
  const codexHome = resolveCodexHome(customHome);
  let targetThreadId = threadId;
  const effectiveClientId =
    clientThreadId || (typeof targetThreadId === "string" && targetThreadId.startsWith("client-new-thread:") ? targetThreadId : null);

  if (effectiveClientId) {
    const mapped = resolveClientThreadBinding(codexHome, effectiveClientId);
    if (mapped) {
      targetThreadId = mapped;
    } else if (!threadId || threadId.startsWith("client-new-thread:")) {
      const recentThreads = includeRecentThreads ? listRecentThreads({ codexHome, limit: 15 }) : [];
      const baseline = getHistoricalBaseline(codexHome, nowMs);
      const fallbackQuota = findLatestQuotaFallback(codexHome, nowMs);
      return {
        generatedAtMs: nowMs,
        codexHome,
        found: true,
        isDraft: true,
        thread: {
          id: effectiveClientId,
          parentThreadId: null,
          title: "新对话 (待发送)",
          model: null,
          reasoningEffort: null,
          cwd: null,
          tokensUsed: 0,
          updatedAtMs: nowMs,
          isSubagent: false,
          agentNickname: null,
          agentRole: null,
        },
        backgroundTasks: [],
        progress: computeTaskProgressAndEta({ turns: [], explicitPlan: null, baseline, nowMs, fileMtimeMs: nowMs }),
        quota: fallbackQuota ? { ...fallbackQuota, fromFallback: true } : null,
        context: null,
        totalUsage: null,
        speed: summarizeSpeed([], null),
        subagents: { items: [], activeCount: 0, idleCount: 0, completedCount: 0, stoppedCount: 0, totalCount: 0 },
        recentThreads,
      };
    }
  }

  const thread = getThreadRecord(codexHome, targetThreadId);
  const recentThreads = includeRecentThreads ? listRecentThreads({ codexHome, limit: 15 }) : [];
  const baseline = getHistoricalBaseline(codexHome, nowMs);

  if (!thread) {
    const fallbackQuota = findLatestQuotaFallback(codexHome, nowMs);
    return {
      generatedAtMs: nowMs,
      codexHome,
      found: false,
      thread: null,
      backgroundTasks: [],
      progress: computeTaskProgressAndEta({ turns: [], explicitPlan: null, baseline, nowMs, fileMtimeMs: nowMs }),
      quota: fallbackQuota,
      context: null,
      speed: summarizeSpeed([], null),
      subagents: { items: [], activeCount: 0, idleCount: 0, completedCount: 0, stoppedCount: 0, totalCount: 0 },
      recentThreads,
    };
  }

  const parsed = parseRolloutFile(thread.rolloutPath, nowMs);
  const turns = parsed?.turns ?? [];
  const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const subagents = getSubagentTree(codexHome, thread.id, nowMs);
  const resolvedModel = thread.model || parsed?.modelFromContext || null;

  const progress = computeTaskProgressAndEta({
    turns,
    explicitPlan: parsed?.explicitPlan ?? null,
    baseline,
    nowMs,
    fileMtimeMs: parsed?.fileMtimeMs ?? thread.updatedAtMs ?? nowMs,
    activeSubagentsCount: subagents.activeCount,
    threadModel: resolvedModel,
  });

  const backgroundTasks = [
    ...progress.runningTools.map((t) => ({
      kind: "tool",
      label: t.name,
      detail: t.summary,
      durationMs: t.durationMs,
    })),
    ...subagents.items
      .filter((s) => s.status === "running")
      .map((s) => ({
        kind: "subagent",
        id: s.id,
        label: s.label,
        detail: s.model || "子智能体",
        durationMs: s.durationMs,
      })),
  ];

  let quota = parsed?.latestRateLimits ?? null;
  let quotaFromFallback = false;
  if (!quota) {
    quota = findLatestQuotaFallback(codexHome, nowMs);
    quotaFromFallback = Boolean(quota);
  }

  const speed = summarizeSpeed(parsed?.speedSamples ?? [], latestTurn);

  return {
    generatedAtMs: nowMs,
    codexHome,
    found: true,
    thread: {
      id: thread.id,
      parentThreadId: thread.parentThreadId,
      title: thread.title,
      model: resolvedModel,
      reasoningEffort: thread.reasoningEffort,
      cwd: thread.cwd || parsed?.sessionMeta?.cwd || null,
      tokensUsed: thread.tokensUsed || parsed?.latestTotalUsage?.totalTokens || 0,
      updatedAtMs: Math.max(thread.updatedAtMs || 0, parsed?.fileMtimeMs || 0),
      isSubagent: Boolean(thread.parentThreadId),
      agentNickname: thread.agentNickname,
      agentRole: thread.agentRole,
    },
    backgroundTasks,
    progress,
    quota: quota ? { ...quota, fromFallback: quotaFromFallback } : null,
    context: parsed?.latestContext ?? null,
    totalUsage: parsed?.latestTotalUsage ?? null,
    speed,
    subagents,
    recentThreads,
  };
}
