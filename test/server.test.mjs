import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(PROJECT_ROOT, "src", "server.mjs");

test("MCP stdio server exposes thread-only entrypoint, boundThreadId, updater tools, and v3 panel", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    cwd: PROJECT_ROOT,
  });

  const client = new Client({ name: "codex-overview-test-client", version: "1.1.0" });
  await client.connect(transport);

  try {
    const serverInfo = client.getServerVersion();
    assert.equal(serverInfo?.version, "1.1.0");
    assert.ok(Array.isArray(serverInfo?.icons) && serverInfo.icons.length > 0);

    const toolsResult = await client.listTools();
    const names = toolsResult.tools.map((t) => t.name);
    assert.ok(names.includes("codex_overview_panel"));
    assert.ok(names.includes("codex_overview_snapshot"));
    assert.ok(names.includes("codex_list_threads"));
    assert.ok(names.includes("codex_overview_check_update"));
    assert.ok(names.includes("codex_overview_apply_update"));

    const panelTool = toolsResult.tools.find((t) => t.name === "codex_overview_panel");
    assert.equal(panelTool._meta?.ui?.resourceUri, "ui://codex-overview/antigravity-panel-v3.html");
    assert.equal(panelTool.annotations?.readOnlyHint, true);
    assert.deepEqual(panelTool.inputSchema?.properties ?? {}, {});

    const entrypoints = panelTool._meta?.["openai/ui"]?.entrypoints ?? [];
    assert.ok(entrypoints.some((e) => e.type === "thread"), "Expected thread entrypoint");
    assert.ok(!entrypoints.some((e) => e.type === "global"), "Should not register fullscreen global entrypoint");

    const readRes = await client.readResource({ uri: "ui://codex-overview/antigravity-panel-v3.html" });
    assert.equal(readRes.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(readRes.contents[0].text.includes("orbParticleTarget"));
    assert.ok(readRes.contents[0].text.includes("pt-dot-progress-edge"));
    assert.ok(readRes.contents[0].text.includes("eta-live-pill"));
    assert.ok(readRes.contents[0].text.includes("codex_overview_check_update"));

    const callRes = await client.callTool({ name: "codex_overview_panel", arguments: {} });
    assert.ok(callRes.structuredContent?.progress?.orbMode);
    assert.ok("boundThreadId" in callRes.structuredContent);
    assert.ok(callRes.structuredContent?.update?.currentVersion);
  } finally {
    await client.close();
  }
});
