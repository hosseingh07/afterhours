import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { stopOtherLoop } from "../src/lock.ts";

test("stopOtherLoop ends a loop started elsewhere and clears a stale lock", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-lock-"));
  const file = path.join(dir, "agent.lock");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    await new Promise<void>((resolve) => child.once("spawn", resolve));
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    assert.deepEqual(stopOtherLoop(file), { stopped: false, pid: null }); // nothing was ever started

    fs.writeFileSync(file, JSON.stringify({ pid: child.pid, at: new Date().toISOString() }));
    assert.deepEqual(stopOtherLoop(file), { stopped: true, pid: child.pid });
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
    assert.ok(child.exitCode !== null || child.signalCode !== null);

    assert.deepEqual(stopOtherLoop(file), { stopped: false, pid: null }); // the lock belonged to a dead process
    assert.equal(fs.existsSync(file), false);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
