#!/usr/bin/env node
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import { buildOverviewSnapshot, listRecentThreads, resolveCallingThreadId } from "./telemetry.mjs";
import { applySelfUpdate, checkForUpdates, CURRENT_VERSION, getCachedUpdateInfo } from "./updater.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WIDGET_URI = "ui://codex-overview/antigravity-panel-v4.html";
const PANEL_HTML_PATH = path.join(ROOT_DIR, "public", "panel.html");
const ICON_SVG_PATH = path.join(ROOT_DIR, "assets", "icon.svg");

function loadPanelHtml() {
  return readFileSync(PANEL_HTML_PATH, "utf8");
}

function loadIconDataUri() {
  try {
    const svg = readFileSync(ICON_SVG_PATH, "utf8");
    return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
  } catch {
    return null;
  }
}

const SERVER_ICONS = (() => {
  const src = loadIconDataUri();
  return src ? [{ src, mimeType: "image/svg+xml", sizes: ["any"] }] : undefined;
})();

function formatDurationShort(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "--";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function summarizeSnapshotText(snapshot) {
  if (!snapshot.found || !snapshot.thread) {
    return "概览面板已就绪。";
  }
  const parts = [`${snapshot.progress.headline} (${formatDurationShort(snapshot.progress.elapsedMs)})`];
  if (snapshot.quota?.primary5h && snapshot.quota?.secondaryWeekly) {
    parts.push(
      `Codex 5h ${Math.round(snapshot.quota.primary5h.remainingPercent)}% / 周 ${Math.round(snapshot.quota.secondaryWeekly.remainingPercent)}%`
    );
  }
  return `概览面板已打开: ${parts.join(" | ")}`;
}

function scheduleBackgroundUpdateCheck() {
  if (process.env.NODE_TEST_CONTEXT) return;
  const timer = setTimeout(() => {
    void checkForUpdates().catch(() => {});
  }, 1500);
  timer.unref?.();
}

export function createOverviewServer() {
  const server = new McpServer({
    name: "codex-overview-panel",
    version: CURRENT_VERSION,
    ...(SERVER_ICONS ? { icons: SERVER_ICONS } : {}),
  });

  registerAppResource(
    server,
    "codex-overview-panel-ui",
    WIDGET_URI,
    {},
    async () => ({
      contents: [
        {
          uri: WIDGET_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadPanelHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
              csp: {
                connectDomains: [],
                resourceDomains: [],
              },
            },
            "openai/widgetDescription":
              "Antigravity-style Codex Overview conversation panel with per-thread isolation, 10-state 3D morphing particle orb, 20-dot progress bar, live ETA countdown, tool call rail, Codex 5h/weekly quota, subagents, and update checker.",
          },
        },
      ],
    })
  );

  registerAppTool(
    server,
    "codex_overview_panel",
    {
      title: "概览面板",
      description:
        "App-only right-side Overview conversation panel showing 10-state 3D particle task progress, live ETA countdown, steps, tool calls, Codex 5h/weekly quota, and subagents.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URI,
          visibility: ["app"],
        },
        "openai/ui": {
          entrypoints: [{ type: "thread" }],
        },
        "openai/visibility": "private",
        "openai/outputTemplate": WIDGET_URI,
        "openai/widgetAccessible": true,
      },
    },
    async (_args, extra) => {
      const explicitThreadId = resolveCallingThreadId({ extra });
      const base = buildOverviewSnapshot({
        threadId: explicitThreadId || undefined,
        includeRecentThreads: true,
      });
      const snapshot = {
        ...base,
        boundThreadId: explicitThreadId || null,
        update: getCachedUpdateInfo(),
      };
      return {
        content: [
          {
            type: "text",
            text: summarizeSnapshotText(snapshot),
          },
        ],
        structuredContent: snapshot,
        _meta: {
          "openai/outputTemplate": WIDGET_URI,
        },
      };
    }
  );

  server.registerTool(
    "codex_overview_snapshot",
    {
      title: "刷新概览快照",
      description: "App-only read-only telemetry snapshot refresh for the Overview panel.",
      inputSchema: {
        threadId: z.string().optional().describe("Optional Codex thread ID to inspect."),
        clientThreadId: z.string().optional().describe("Optional Codex draft clientThreadId to resolve."),
        includeRecentThreads: z.boolean().optional().default(true),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: { visibility: ["app"] },
        "openai/visibility": "private",
        "openai/widgetAccessible": true,
      },
    },
    async ({ threadId, clientThreadId, includeRecentThreads }) => {
      const base = buildOverviewSnapshot({
        threadId,
        clientThreadId,
        includeRecentThreads: includeRecentThreads !== false,
      });
      const snapshot = {
        ...base,
        update: getCachedUpdateInfo(),
      };
      return {
        content: [
          {
            type: "text",
            text: summarizeSnapshotText(snapshot),
          },
        ],
        structuredContent: snapshot,
      };
    }
  );

  server.registerTool(
    "codex_list_threads",
    {
      title: "列出最近 Codex 会话",
      description: "App-only helper to list recent Codex threads.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().default(15),
        includeSubagents: z.boolean().optional().default(false),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: { visibility: ["app"] },
        "openai/visibility": "private",
        "openai/widgetAccessible": true,
      },
    },
    async ({ limit, includeSubagents }) => {
      const threads = listRecentThreads({ limit, includeSubagents });
      return {
        content: [
          {
            type: "text",
            text: `找到 ${threads.length} 个最近 Codex 会话。`,
          },
        ],
        structuredContent: { threads },
      };
    }
  );

  server.registerTool(
    "codex_overview_check_update",
    {
      title: "检查插件更新",
      description: "App-only helper to check GitHub for the latest codex-overview-panel release.",
      inputSchema: {
        force: z.boolean().optional().default(true),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
      },
      _meta: {
        ui: { visibility: ["app"] },
        "openai/visibility": "private",
        "openai/widgetAccessible": true,
      },
    },
    async ({ force }) => {
      const update = await checkForUpdates({ force: force !== false });
      return {
        content: [
          {
            type: "text",
            text: update.hasUpdate
              ? `发现新版本 v${update.latestVersion}（当前 v${update.currentVersion}）`
              : `当前已是最新版本 v${update.currentVersion}`,
          },
        ],
        structuredContent: { update },
      };
    }
  );

  server.registerTool(
    "codex_overview_apply_update",
    {
      title: "一键更新插件",
      description: "App-only helper to download and install the latest codex-overview-panel release.",
      inputSchema: {},
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
      },
      _meta: {
        ui: { visibility: ["app"] },
        "openai/visibility": "private",
        "openai/widgetAccessible": true,
      },
    },
    async () => {
      const result = await applySelfUpdate();
      return {
        content: [
          {
            type: "text",
            text: result.message,
          },
        ],
        structuredContent: result,
      };
    }
  );

  return server;
}

function parseCliArgs(argv) {
  const args = { http: false, host: "127.0.0.1", port: Number(process.env.PORT ?? 3847) };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--http") args.http = true;
    else if (token === "--host" && argv[i + 1]) args.host = argv[++i];
    else if (token === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
  }
  return args;
}

async function startStdio() {
  scheduleBackgroundUpdateCheck();
  const server = createOverviewServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startHttp({ host, port }) {
  scheduleBackgroundUpdateCheck();
  const MCP_PATH = "/mcp";
  const httpServer = createServer(async (req, res) => {
    if (!req.url) {
      res.writeHead(400).end("Missing URL");
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host ?? `${host}:${port}`}`);
    const isMcpRoute = url.pathname === MCP_PATH || url.pathname.startsWith(`${MCP_PATH}/`);

    if (req.method === "OPTIONS" && isMcpRoute) {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "content-type, mcp-session-id",
        "Access-Control-Expose-Headers": "Mcp-Session-Id",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, name: "codex-overview-panel", version: CURRENT_VERSION }));
      return;
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/preview")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(loadPanelHtml());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/snapshot") {
      const threadId = url.searchParams.get("threadId") || undefined;
      const clientThreadId = url.searchParams.get("clientThreadId") || undefined;
      const base = buildOverviewSnapshot({ threadId, clientThreadId, includeRecentThreads: true });
      const snapshot = { ...base, update: getCachedUpdateInfo() };
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(snapshot));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/check-update") {
      const update = await checkForUpdates({ force: url.searchParams.get("force") !== "0" });
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ update }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/apply-update") {
      const result = await applySelfUpdate();
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(result));
      return;
    }

    if (isMcpRoute && ["POST", "GET", "DELETE"].includes(req.method ?? "")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
      const server = createOverviewServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res);
      } catch (error) {
        console.error("MCP request error:", error);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Internal server error" }));
        }
      }
      return;
    }

    res.writeHead(404).end("Not Found");
  });

  httpServer.listen(port, host, () => {
    console.error(`codex-overview-panel MCP: http://${host}:${port}${MCP_PATH}`);
    console.error(`codex-overview-panel preview: http://${host}:${port}/preview`);
  });
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.http) await startHttp(cli);
  else await startStdio();
}
