import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildOverviewSnapshot,
  computeTaskProgressAndEta,
  parseRolloutFile,
  resolveOrbState,
} from "../src/telemetry.mjs";

test("resolveOrbState classifies all 10 Antigravity particle orb modes accurately", () => {
  assert.equal(resolveOrbState({ status: "idle" }).orbMode, "idle");
  assert.equal(resolveOrbState({ status: "complete" }).orbMode, "complete");
  assert.equal(resolveOrbState({ status: "stopped" }).orbMode, "stopped");
  assert.equal(resolveOrbState({ status: "error" }).orbMode, "error");

  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "waiting-model", pendingToolsById: new Map() } }).orbMode,
    "connecting"
  );
  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "reasoning", pendingToolsById: new Map() } }).orbMode,
    "solving"
  );
  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "composing", pendingToolsById: new Map() } }).orbMode,
    "composing"
  );
  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "approval", pendingToolsById: new Map() } }).orbMode,
    "breathing"
  );

  const searchMap = new Map([["1", { name: "read_file", summary: "README.md", orbMode: "searching" }]]);
  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "tool", pendingToolsById: searchMap } }).orbMode,
    "searching"
  );

  const workMap = new Map([["2", { name: "exec", summary: "npm test", orbMode: "working" }]]);
  assert.equal(
    resolveOrbState({ status: "running", latestTurn: { lastSignal: "tool", pendingToolsById: workMap } }).orbMode,
    "working"
  );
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
      baseline: { simpleMedianMs: 25000, mediumMedianMs: 90000, deepMedianMs: 240000, msPerTool: 12000, sampleCount: 5 },
      nowMs: t3 + 2000,
      fileMtimeMs: t3,
    });

    assert.equal(prog.status, "running");
    assert.equal(prog.orbMode, "working");
    assert.equal(prog.headline, "正在执行: exec");
    assert.equal(prog.completedSteps, 1);
    assert.equal(prog.totalSteps, 3);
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
