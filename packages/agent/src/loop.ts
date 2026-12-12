import path from "node:path";
import { runCycle, type CycleOutcome, type CycleDeps } from "./cycle.ts";
import { REPO_ROOT, type Config } from "./config.ts";
import { acquireLock } from "./lock.ts";
import { buildSnapshot, writeSnapshot } from "./publish.ts";
import { publishToGit } from "./publish-git.ts";
import type { Runtime } from "./runtime.ts";

function log(line: string): void {
  console.log(`[${new Date().toISOString()}] ${line}`);
}

export interface OnceOptions {
  force?: boolean;
  analyzeBackMinutes?: number;
  research?: boolean;
  status?: "running" | "stopped" | "killed";
  nextCycleAt?: string | null;
}

/** One cycle plus everything that has to happen after it: snapshot, optional git publish. */
export async function runOnce(runtime: Runtime, options: OnceOptions = {}): Promise<CycleOutcome> {
  const deps: CycleDeps = {
    config: runtime.config,
    store: runtime.store,
    clients: runtime.clients,
    getter: runtime.getter,
    analyzer: runtime.analyzer,
    isKilled: runtime.isKilled,
  };
  const outcome = await runCycle(deps, {
    force: options.force,
    analyzeBackMinutes: options.analyzeBackMinutes,
    research: options.research,
  });
  const s = outcome.summary;
  log(
    `cycle ${s.finishedAt}: session="${s.session}" payments=${s.payments} ($${s.spentUsdc.toFixed(4)}) newItems=${s.newItems} decisions=${s.decisions} entries=${s.entries} exits=${s.exits} blocks=${s.riskBlocks} errors=${s.errors}${s.killed ? " KILLED" : ""}`,
  );
  const snapshot = buildSnapshot({
    config: runtime.config,
    store: runtime.store,
    view: outcome.view,
    status: options.status ?? "stopped",
    nextCycleAt: options.nextCycleAt ?? null,
    llmName: runtime.llmName,
    walletAddress: runtime.walletAddress,
    builderCode: runtime.builderCode,
  });
  writeSnapshot(snapshot, runtime.config.snapshotDir);
  if (runtime.config.publish.mode === "git") publishData(runtime.config);
  return outcome;
}

let lastDataPushAt = 0;

/**
 * Pushes the freshly written data files to the Pages branch (site files are left alone).
 * GitHub Pages rebuilds on every push and allows about 10 builds an hour, so pushes are rate limited.
 */
export function publishData(config: Config): void {
  const now = Date.now();
  if (now - lastDataPushAt < config.publish.minIntervalSeconds * 1000) return;
  const result = publishToGit({
    root: REPO_ROOT,
    branch: config.publish.branch,
    dataDir: config.snapshotDir,
    siteDir: path.join(REPO_ROOT, "apps/web/dist"),
    includeSite: false,
  });
  if (result.ok) lastDataPushAt = now;
  log(`publish: ${result.ok ? result.detail : `FAILED — ${result.detail}`}`);
}

export function publishSite(config: Config): void {
  const result = publishToGit({
    root: REPO_ROOT,
    branch: config.publish.branch,
    dataDir: config.snapshotDir,
    siteDir: path.join(REPO_ROOT, "apps/web/dist"),
    includeSite: true,
    message: `site: ${new Date().toISOString()}`,
  });
  log(`publish site: ${result.ok ? result.detail : `FAILED — ${result.detail}`}`);
  if (!result.ok) process.exitCode = 1;
}

/** Runs cycles forever on a fixed interval. Ctrl+C stops it cleanly and releases the lock. */
export async function runLoop(runtime: Runtime): Promise<void> {
  const { config } = runtime;
  const release = await acquireLock(path.join(config.dataDir, "agent.lock"));
  const deps: CycleDeps = {
    config,
    store: runtime.store,
    clients: runtime.clients,
    getter: runtime.getter,
    analyzer: runtime.analyzer,
    isKilled: runtime.isKilled,
  };
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  log(`loop started: mode=${config.dryRun ? "dry-run" : "LIVE"} wallet=${runtime.walletAddress ?? "none"} builderCode=${runtime.builderCode ?? "none"} engine=${runtime.llmName} every=${config.loop.pollSeconds}s`);
  log(`kill switch: run \`pnpm agent kill\` (or create ${runtime.killFile}) to stop every transaction.`);

  try {
    while (!stopping) {
      const killed = runtime.isKilled();
      const nextAt = new Date(Date.now() + config.loop.pollSeconds * 1000).toISOString();
      try {
        await runOnce(runtime, { status: killed ? "killed" : "running", nextCycleAt: nextAt });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        runtime.store.append("error", { where: "cycle", message });
        log(`cycle failed: ${message}`);
      }
      for (let waited = 0; waited < config.loop.pollSeconds * 1000 && !stopping; waited += 1000) {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    release();
    log("loop stopped");
  }
}
