import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { builderDataSuffix } from "@afterhours/chain";
import { Store } from "@afterhours/db";
import { ConfigError, loadConfig, REPO_ROOT } from "../src/config.ts";
import { createRuntime } from "../src/runtime.ts";

/** A throwaway key for offline signing. It has never been funded and never will be. */
const TEST_KEY = `0x${"01".repeat(32)}`;

/** A fresh data directory per call, so no test touches the real log. */
function env(overrides: Record<string, string>): Record<string, string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-code-"));
  return { DATA_DIR: dir, SNAPSHOT_DIR: path.join(dir, "snap"), DATABASE_FILE: path.join(dir, "test.db"), ...overrides };
}

const live = { DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY };

test("going live requires the Builder Code and it can only come from the environment", () => {
  assert.throws(
    () => loadConfig(env(live), REPO_ROOT),
    (error: unknown) => error instanceof ConfigError && /BUILDER_CODE is required in live mode/.test(error.message),
  );
  assert.equal(loadConfig(env({ ...live, BUILDER_CODE: "bc_testcode" }), REPO_ROOT).builderCode, "bc_testcode");
  assert.throws(
    () => loadConfig(env({ ...live, BUILDER_CODE: "not-a-code" }), REPO_ROOT),
    (error: unknown) => error instanceof ConfigError && /BUILDER_CODE must look like/.test(error.message),
  );
  // Dry-run signs nothing, so it does not need one.
  assert.equal(loadConfig(env({}), REPO_ROOT).builderCode, null);
});

test("the live runtime uses the configured code, asks nobody for one and stores none", async () => {
  const config = loadConfig(env({ ...live, BUILDER_CODE: "bc_testcode" }), REPO_ROOT);
  const store = new Store(config.dbFile);
  // A code remembered from an earlier start must never win over .env.
  store.setSetting("builderCode", "bc_remembered");

  const requested: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    requested.push(String(input));
    throw new Error("the runtime must not reach the network while it starts");
  }) as typeof fetch;
  let runtime: Awaited<ReturnType<typeof createRuntime>> | null = null;
  try {
    runtime = await createRuntime(config, { store });
    assert.equal(runtime.builderCode, "bc_testcode");
    assert.equal(runtime.dataSuffix, builderDataSuffix("bc_testcode"));
    assert.notEqual(runtime.getter, null, "live mode needs the paid fetcher");
    assert.equal(requested.length, 0, "no request to Base for a code");
  } finally {
    globalThis.fetch = realFetch;
    runtime?.store.close();
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  }
});
