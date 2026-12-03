import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { checkForUpdates, compareSemver, CURRENT_VERSION, resetUpdaterCacheForTests } from "../src/updater.mjs";

test("compareSemver orders semantic versions accurately", () => {
  assert.equal(compareSemver("1.1.0", "1.1.0"), 0);
  assert.equal(compareSemver("v1.1.0", "1.2.0"), -1);
  assert.equal(compareSemver("1.2.0", "v1.1.9"), 1);
  assert.equal(compareSemver("1.1.0", "2.0.0"), -1);
});

test("checkForUpdates detects newer GitHub release and persists cache", async () => {
  const prevCodexHome = process.env.CODEX_HOME;
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "codex-upd-test-"));
  process.env.CODEX_HOME = tmpHome;
  resetUpdaterCacheForTests();

  try {
    const fakeFetch = async () => ({
      ok: true,
      json: async () => ({
        tag_name: "v9.9.9",
        html_url: "https://github.com/ghy065178-blip/codex-overview-panel/releases/tag/v9.9.9",
        body: "New features & fixes",
      }),
    });

    const info = await checkForUpdates({ force: true, fetchFn: fakeFetch });
    assert.equal(info.currentVersion, CURRENT_VERSION);
    assert.equal(info.latestVersion, "9.9.9");
    assert.equal(info.hasUpdate, true);
    assert.ok(info.releaseUrl.includes("v9.9.9"));

    // Subsequent non-forced call should hit cache without calling fetch again
    const cached = await checkForUpdates({
      force: false,
      fetchFn: async () => {
        throw new Error("Should not hit network when cache is fresh");
      },
    });
    assert.equal(cached.latestVersion, "9.9.9");
  } finally {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    resetUpdaterCacheForTests();
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
