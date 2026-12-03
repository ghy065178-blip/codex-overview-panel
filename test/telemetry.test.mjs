import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  buildOverviewSnapshot,
  computeTaskProgressAndEta,
  parseRolloutFile,
  readUserActivityTimes,
  resolveCallingThreadId,
  resolveOrbState,
} from "../src/telemetry.mjs";

test("resolveOrbState classifies all 10 Antigravity particle orb modes and phase wait timers", () => {
  const baseNow = 1_796_300_000_000;
  assert.equal(resolveOrbState({ status: "idle", nowMs: baseNow }).orbMode, "idle");
  assert.equal(resolveOrbState({ status: "complete", nowMs: baseNow }).orbMode, "complete");
  assert.equal(resolveOrbState({ status: "stopped", nowMs: baseNow }).orbMode, "stopped");
  assert.equal(resolveOrbState({ status: "error", nowMs: baseNow }).orbMode, "error");

  const waitRes = resolveOrbState({
    status: "running",
    nowMs: baseNow + 12_000,
    latestTurn: {
      startedAtMs: baseNow,
      lastStepTransitionAtMs: baseNow,
      lastActivityAtMs: baseNow + 10_000,
      lastSignal: "waiting-model",
      pendingToolsById: new Map(),
    },
  });
  assert.equal(waitRes.orbMode, "connecting");
  assert.equal(waitRes.phase, "thinking");
  assert.equal(waitRes.phaseDetail, "waiting-model");
  assert.equal(waitRes.headline, "等待模型响应 (12s)");

  const reasonRes = resolveOrbState({
    status: "running",
    nowMs: baseNow + 8_000,
    latestTurn: {
      startedAtMs: baseNow,
      lastStepTransitionAtMs: baseNow,
      lastActivityAtMs: baseNow + 7_000,
      lastSignal: "reasoning",
      pendingToolsById: new Map(),
    },
  });
  assert.equal(reasonRes.orbMode, "solving");
  assert.equal(reasonRes.headline, "正在思考 (8s)");

  const composeRes = resolveOrbState({
    status: "running",
    nowMs: baseNow + 5_000,
    latestTurn: {
      startedAtMs: baseNow,
      lastStepTransitionAtMs: baseNow,
      lastActivityAtMs: baseNow + 4_000,
      lastSignal: "composing",
      pendingToolsById: new Map(),
    },
  });
  assert.equal(composeRes.orbMode, "composing");

  const approvalRes = resolveOrbState({
    status: "running",
    nowMs: baseNow + 5_000,
    latestTurn: {
      startedAtMs: baseNow,
      lastStepTransitionAtMs: baseNow,
      lastActivityAtMs: baseNow + 4_000,
      lastSignal: "approval",
      pendingToolsById: new Map(),
    },
  });
  assert.equal(approvalRes.orbMode, "breathing");
  assert.equal(approvalRes.isWarning, true);

  const searchMap = new Map([["1", { name: "read_file", summary: "README.md", orbMode: "searching", startedAtMs: baseNow }]]);
  assert.equal(
    resolveOrbState({ status: "running", nowMs: baseNow + 1000, latestTurn: { lastSignal: "tool", pendingToolsById: searchMap } }).orbMode,
    "searching"
  );

  const workMap = new Map([["2", { name: "exec", summary: "npm test", orbMode: "working", startedAtMs: baseNow }]]);
  assert.equal(
    resolveOrbState({ status: "running", nowMs: baseNow + 1000, latestTurn: { lastSignal: "tool", pendingToolsById: workMap } }).orbMode,
    "working"
  );
});

test("readUserActivityTimes and resolveCallingThreadId respect UI switch timestamps and active turns", () => {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "codex-bind-test-"));
  try {
    const tA = "11111111-1111-4111-8111-111111111111";
    const tB = "22222222-2222-4222-8222-222222222222";

    const sessDir = path.join(tmpHome, "sessions", "2026", "12", "03");
    mkdirSync(sessDir, { recursive: true });
    const pA = path.join(sessDir, `rollout-a-${tA}.jsonl`);
    const pB = path.join(sessDir, `rollout-b-${tB}.jsonl`);
    writeFileSync(pA, JSON.stringify({ timestamp: "2026-12-03T10:00:00Z", type: "event_msg", payload: { type: "task_complete", duration_ms: 5000 } }) + "\n");
    writeFileSync(pB, JSON.stringify({ timestamp: "2026-12-03T09:00:00Z", type: "event_msg", payload: { type: "task_complete", duration_ms: 4000 } }) + "\n");

    const stateDb = new DatabaseSync(path.join(tmpHome, "state_5.sqlite"));
    stateDb.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, source TEXT NOT NULL, model_provider TEXT NOT NULL,
        cwd TEXT NOT NULL, title TEXT NOT NULL, sandbox_policy TEXT NOT NULL,
        approval_mode TEXT NOT NULL, tokens_used INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0, first_user_message TEXT NOT NULL DEFAULT '',
        agent_nickname TEXT, agent_role TEXT, model TEXT, reasoning_effort TEXT,
        created_at_ms INTEGER, updated_at_ms INTEGER, recency_at INTEGER DEFAULT 0, recency_at_ms INTEGER DEFAULT 0
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT NOT NULL PRIMARY KEY, status TEXT NOT NULL);
    `);
    stateDb.prepare("INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode, updated_at_ms, recency_at_ms) VALUES (?, ?, 1000, 2000, 'vscode', 'openai', '/tmp', 'Thread A', 'rw', 'on-request', 2000000, 2000000)").run(tA, pA);
    stateDb.prepare("INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode, updated_at_ms, recency_at_ms) VALUES (?, ?, 1000, 1500, 'vscode', 'openai', '/tmp', 'Thread B', 'rw', 'on-request', 1500000, 1500000)").run(tB, pB);
    stateDb.close();

    // User clicked Thread B more recently in Codex UI (.codex-global-state.sqlite)
    const globalDb = new DatabaseSync(path.join(tmpHome, ".codex-global-state.sqlite"));
    globalDb.exec("CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID;");
    globalDb.prepare("INSERT INTO settings (scope, key, value) VALUES ('electron-owner-atoms:test', 'thread-user-activity-times-v1', ?)").run(
      JSON.stringify({ [`["local","${tA}"]`]: 2000000, [`["local","${tB}"]`]: 9000000 })
    );
    globalDb.close();

    const actMap = readUserActivityTimes(tmpHome);
    assert.equal(actMap.get(tB), 9000000);

    const activeSnap = buildOverviewSnapshot({ codexHome: tmpHome });
    assert.equal(activeSnap.thread.id, tB, "Should select Thread B based on latest UI focus activity");

    // Explicit meta overrides everything
    const metaResolved = resolveCallingThreadId({ codexHome: tmpHome, extra: { _meta: { threadId: tA } } });
    assert.equal(metaResolved, tA);

    // Without explicit meta, static UI launch returns null so panel tracks active conversation
    assert.equal(resolveCallingThreadId({ codexHome: tmpHome, extra: {} }), null);

    // Draft client-new-thread handling: unbound draft shows clean idle draft snapshot
    const draftSnap = buildOverviewSnapshot({
      codexHome: tmpHome,
      clientThreadId: "client-new-thread:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    assert.equal(draftSnap.isDraft, true);
    assert.equal(draftSnap.progress.status, "idle");
    assert.equal(draftSnap.thread.title, "新对话 (待发送)");

    // Bound client-new-thread in client-thread-bindings-v1 resolves to mapped UUID
    const globalDb2 = new DatabaseSync(path.join(tmpHome, ".codex-global-state.sqlite"));
    globalDb2
      .prepare("INSERT INTO settings (scope, key, value) VALUES ('electron-owner-atoms:test', 'client-thread-bindings-v1', ?)")
      .run(JSON.stringify({ "client-new-thread:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": tA }));
    globalDb2.close();

    const boundDraftSnap = buildOverviewSnapshot({
      codexHome: tmpHome,
      clientThreadId: "client-new-thread:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    assert.equal(Boolean(boundDraftSnap.isDraft), false);
    assert.equal(boundDraftSnap.thread.id, tA);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("parseRolloutFile tracks active tool calls, steps, ETA, quota, context, and speed", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "codex-ov-test-"));
  try {
    const rolloutPath = path.join(tmpDir, "rollout-active.jsonl");
    const t0 = Date.parse("2026-12-03T06:00:00.000Z");
    const t1 = t0 + 8_000;
    const t2 = t0 + 20_000;
    const t3 = t0 + 30_000;

    const lines = [
      { timestamp: new Date(t0).toISOString(), type: "event_msg", payload: { type: "task_started", turn_id: "turn-1", started_at: Math.floor(t0 / 1000), model_context_window: 400000 } },
      {
        timestamp: new Date(t1).toISOString(),
        type: "response_item",
        payload: {
          type: "function_call",
          call_id: "c1",
          name: "update_plan",
          arguments: JSON.stringify({
            plan: [
              { step: "读取配置", status: "completed" },
              { step: "执行构建", status: "in_progress" },
              { step: "运行测试", status: "pending" },
            ],
          }),
        },
      },
      { timestamp: new Date(t1 + 500).toISOString(), type: "response_item", payload: { type: "function_call_output", call_id: "c1" } },
      {
        timestamp: new Date(t2).toISOString(),
        type: "response_item",
        payload: { type: "custom_tool_call", call_id: "c2", name: "exec", arguments: JSON.stringify({ cmd: "npm test" }) },
      },
      {
        timestamp: new Date(t3).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 60000, cached_input_tokens: 30000, output_tokens: 800, total_tokens: 60800 },
            total_token_usage: { input_tokens: 120000, cached_input_tokens: 60000, output_tokens: 1600, total_tokens: 121600 },
            model_context_window: 400000,
          },
          rate_limits: {
            limit_id: "codex",
            primary: { used_percent: 15, window_minutes: 300, resets_at: Math.floor((t3 + 3600_000) / 1000) },
            secondary: { used_percent: 25, window_minutes: 10080, resets_at: Math.floor((t3 + 86400_000) / 1000) },
          },
        },
      },
    ];

    writeFileSync(rolloutPath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    const parsed = parseRolloutFile(rolloutPath, t3 + 2000);
    const prog = computeTaskProgressAndEta({
      turns: parsed.turns,
      explicitPlan: parsed.explicitPlan,
      baseline: { completedTurns: [{ model: "", promptBucket: "short", toolCalls: 2, durationMs: 45000 }], allMedianMs: 45000, msPerTool: 12000, sampleCount: 1 },
      nowMs: t3 + 2000,
      fileMtimeMs: t3,
    });

    assert.equal(prog.status, "running");
    assert.equal(prog.orbMode, "working");
    assert.equal(prog.headline, "正在执行：exec");
    assert.equal(prog.completedSteps, 1);
    assert.equal(prog.totalSteps, 3);
    assert.equal(prog.progressPercent, 33);
    assert.ok(prog.etaMs >= 3000);
    assert.equal(prog.runningTools.length, 1);
    assert.equal(prog.recentTools.length, 2);
    assert.equal(parsed.latestRateLimits.primary5h.remainingPercent, 85);
    assert.equal(parsed.latestRateLimits.secondaryWeekly.remainingPercent, 75);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("buildOverviewSnapshot parses real local ~/.codex cleanly", () => {
  const snap = buildOverviewSnapshot();
  assert.equal(typeof snap.generatedAtMs, "number");
  assert.ok(snap.progress);
  assert.ok(Array.isArray(snap.backgroundTasks));
  assert.ok(Array.isArray(snap.recentThreads));
});
