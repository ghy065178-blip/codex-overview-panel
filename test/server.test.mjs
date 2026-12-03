import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(PROJECT_ROOT, "src", "server.mjs");

test("MCP stdio server hides all tools from model, exposes thread entrypoint, and loads v4 panel", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    cwd: PROJECT_ROOT,
  });

  const client = new Client({ name: "codex-overview-test-client", version: "1.2.0" });
  await client.connect(transport);

  try {
    const serverInfo = client.getServerVersion();
    assert.equal(serverInfo?.version, "1.2.0");
    assert.ok(Array.isArray(serverInfo?.icons) && serverInfo.icons.length > 0);

    const toolsResult = await client.listTools();
    const expectedTools = [
      "codex_overview_panel",
      "codex_overview_snapshot",
      "codex_list_threads",
      "codex_overview_check_update",
      "codex_overview_apply_update",
    ];
    for (const name of expectedTools) {
      const tool = toolsResult.tools.find((t) => t.name === name);
      assert.ok(tool, `Expected tool ${name}`);
      assert.deepEqual(tool._meta?.ui?.visibility, ["app"], `${name} must be hidden from model`);
      assert.equal(tool._meta?.["openai/visibility"], "private", `${name} must set openai/visibility=private`);
    }

    const panelTool = toolsResult.tools.find((t) => t.name === "codex_overview_panel");
    assert.equal(panelTool._meta?.ui?.resourceUri, "ui://codex-overview/antigravity-panel-v4.html");
    assert.equal(panelTool.annotations?.readOnlyHint, true);
    assert.deepEqual(panelTool.inputSchema?.properties ?? {}, {});

    const entrypoints = panelTool._meta?.["openai/ui"]?.entrypoints ?? [];
    assert.ok(entrypoints.some((e) => e.type === "thread"), "Expected thread entrypoint");
    assert.ok(!entrypoints.some((e) => e.type === "global"), "Should not register fullscreen global entrypoint");

    const readRes = await client.readResource({ uri: "ui://codex-overview/antigravity-panel-v4.html" });
    assert.equal(readRes.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(readRes.contents[0].text.includes("orbParticleTarget"));
    assert.ok(readRes.contents[0].text.includes("pt-dot-progress-edge"));
    assert.ok(readRes.contents[0].text.includes("extractHostThreadHint"));
    assert.ok(readRes.contents[0].text.includes("codex_overview_check_update"));

    const callRes = await client.callTool({ name: "codex_overview_panel", arguments: {} });
    assert.ok(callRes.structuredContent?.progress?.orbMode);
    assert.equal(callRes.structuredContent.boundThreadId, null);
    assert.ok(callRes.structuredContent?.update?.currentVersion);
  } finally {
    await client.close();
  }
});
