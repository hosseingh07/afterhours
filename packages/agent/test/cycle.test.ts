import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { UNIVERSE, USDC, type Clients, type ChainPublicClient } from "@afterhours/chain";
import { Store, deriveState } from "@afterhours/db";
import type { PaymentRecord } from "@afterhours/x402";
import { loadConfig, REPO_ROOT } from "../src/config.ts";
import { runCycle, type CycleDeps } from "../src/cycle.ts";
import { buildSnapshot, writeSnapshot } from "../src/publish.ts";
import { createReplayGetter } from "../src/replay.ts";
import type { Getter } from "../src/sources.ts";

type Prices = Record<string, { bid: number; ask: number; nav: number }>;

const poolOf = (index: number): string => `0x${(index + 1).toString(16).padStart(40, "0")}`;
const FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD";

const prices = (): Prices => ({
  NVDAc: { bid: 125.48, ask: 126.24, nav: 125.96 },
  AAPLc: { bid: 338.68, ask: 340.73, nav: 339.65 },
  METAc: { bid: 676.77, ask: 680.9, nav: 681.07 },
  GOOGLc: { bid: 265.7, ask: 267.37, nav: 266.65 },
});

type ReadArgs = { address: string; functionName: string; args?: readonly unknown[] };

/** Answers exactly the contract reads the agent makes, with prices it reads live from `book`. */
function fakeClients(book: Prices, now: Date = new Date()): Clients {
  const byToken = new Map(UNIVERSE.map((s) => [s.address.toLowerCase(), s]));
  const byFeed = new Map(UNIVERSE.map((s) => [s.navFeed.toLowerCase(), s]));
  const byPool = new Map(UNIVERSE.map((s, i) => [poolOf(i), s]));

  const readContract = async (args: ReadArgs): Promise<unknown> => {
    const address = args.address.toLowerCase();
    const stock = byFeed.get(address) ?? byPool.get(address) ?? byToken.get(address);
    const px = stock ? book[stock.ticker] : undefined;
    switch (args.functionName) {
      case "decimals":
        return 8;
      case "latestRoundData":
        return [1n, BigInt(Math.round(px!.nav * 1e8)), 1n, BigInt(Math.floor(now.getTime() / 1000) - 3600), 1n];
      case "getPool": {
        const token = (args.args as unknown[]).map((a) => String(a).toLowerCase()).find((a) => byToken.has(a));
        const index = UNIVERSE.findIndex((s) => s.address.toLowerCase() === token);
        return index === -1 ? `0x${"0".repeat(40)}` : poolOf(index);
      }
      case "token0":
        return USDC;
      case "slot0": {
        const mark = (px!.bid + px!.ask) / 2;
        return [BigInt(Math.floor(Math.sqrt(100 / mark) * 2 ** 96)), 0, 0, 0, 0, false];
      }
      case "liquidity":
        return 1_000_000n;
      case "factory":
        return FACTORY;
      case "quoteExactInputSingle": {
        const q = args.args![0] as { tokenIn: string; tokenOut: string; amountIn: bigint };
        const s = byToken.get(q.tokenIn.toLowerCase()) ?? byToken.get(q.tokenOut.toLowerCase())!;
        const p = book[s.ticker]!;
        return q.tokenIn.toLowerCase() === USDC.toLowerCase()
          ? BigInt(Math.floor((Number(q.amountIn) / 1e6 / p.ask) * 1e8))
          : BigInt(Math.floor((Number(q.amountIn) / 1e8) * p.bid * 1e6));
      }
      case "balanceOf":
        return 0n;
      default:
        throw new Error(`fake chain: unexpected call ${args.functionName}`);
    }
  };

  const publicClient = {
    readContract,
    multicall: async ({ contracts }: { contracts: ReadArgs[] }) =>
      Promise.all(contracts.map(async (c) => ({ status: "success" as const, result: await readContract(c) }))),
    getBalance: async () => 10n ** 15n,
  } as unknown as ChainPublicClient;
  return { publicClient, walletClient: null, account: null, address: null, dataSuffix: null };
}

function setup(overrides: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-cycle-"));
  const config = loadConfig(
    {
      REPLAY_FILE: path.join(REPO_ROOT, "packages/agent/fixtures/replay-sample.json"),
      DATA_DIR: dir,
      SNAPSHOT_DIR: path.join(dir, "snap"),
      CLOCK_OVERRIDE: "2026-12-12T03:00:00Z", // Saturday 03:00 UTC = Friday 22:00 ET: after hours
      ...overrides,
    },
    REPO_ROOT,
  );
  const store = new Store(path.join(dir, "test.db"));
  const cleanup = () => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, config, store, cleanup };
}

const deps = (config: CycleDeps["config"], store: Store, clients: Clients, getter: Getter | null, killed = () => false): CycleDeps => ({
  config,
  store,
  clients,
  getter,
  analyzer: null,
  isKilled: killed,
});

/** Replay anchored on the agent's overridden clock, as the real runtime does. */
const replay = (config: CycleDeps["config"], file: string): Getter => createReplayGetter(file, () => config.clockOverride ?? new Date());

test("a dry-run cycle: research, decisions, risk gate, simulated trade, snapshot", async () => {
  const { config, store, cleanup } = setup();
  try {
    const outcome = await runCycle(deps(config, store, fakeClients(prices()), replay(config, config.replayFile!)));
    const s = outcome.summary;
    assert.equal(s.errors, 0);
    assert.equal(s.payments, 0); // replay never pays
    assert.equal(s.decisions, 4);
    assert.equal(s.entries, 1);
    assert.equal(s.researched, true);
    assert.equal(s.usEquitiesOpen, false);
    assert.deepEqual(
      store.list().map((e) => e.type),
      ["decision", "trade", "decision", "decision", "decision", "cycle"],
    );

    const trade = store.list({ types: ["trade"] })[0]!;
    assert.equal(trade.payload.ticker, "NVDAc");
    assert.equal(trade.payload.side, "buy");
    assert.equal(trade.payload.simulated, true);
    assert.equal(trade.tx_hash, null);

    // Every decision is logged, including the three that did not trade.
    const decisions = store.list({ types: ["decision"] });
    assert.deepEqual(
      decisions.map((d) => d.payload.outcome),
      ["enter", "no_trade", "no_trade", "no_trade"],
    );
    assert.ok(decisions.every((d) => typeof d.payload.rationale === "string" && (d.payload.rationale as string).length > 10));

    const snapshot = buildSnapshot({ config, store, view: outcome.view, status: "stopped", nextCycleAt: null, llmName: "rules (no model)", walletAddress: null, builderCode: null });
    assert.equal(snapshot.agent.mode, "dry-run");
    assert.equal(snapshot.positions.length, 1);
    assert.equal(snapshot.positions[0]!.simulated, true);
    assert.equal(snapshot.counts.decisions, 4);
    assert.equal(snapshot.counts.noTrades, 3);
    assert.equal(snapshot.tickers.length, 4);
    const file = writeSnapshot(snapshot, config.snapshotDir);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).schemaVersion, 1);
  } finally {
    cleanup();
  }
});

test("a paid result is cached, so the next cycle does not pay again for the same source", async () => {
  const { config, store, cleanup } = setup();
  try {
    let paid = 0;
    const base = replay(config, config.replayFile!);
    // Replay data, but answered the way the live paid fetcher answers: with a settled payment attached.
    const getter: Getter = async (url, init) => {
      const result = await base(url, init);
      if (!result.response.ok) return result;
      paid += 1;
      const payment: PaymentRecord = {
        url,
        serviceName: "agent.massive.com",
        network: "eip155:8453",
        amountUnits: "10000",
        amountUsdc: 0.01,
        txHash: `0x${paid.toString(16).padStart(64, "0")}`,
        latencyMs: 12,
      };
      return { response: result.response, payment };
    };
    const first = await runCycle(deps(config, store, fakeClients(prices()), getter));
    assert.equal(first.summary.errors, 0);
    assert.ok(first.summary.payments > 0);
    assert.ok(Math.abs(deriveState(store.list()).x402Last24hUsd - first.summary.spentUsdc) < 1e-9);

    const paidAfterFirst = paid;
    const second = await runCycle(deps(config, store, fakeClients(prices()), getter));
    assert.equal(second.summary.errors, 0);
    assert.equal(paid, paidAfterFirst);
    assert.equal(second.summary.payments, 0);
  } finally {
    cleanup();
  }
});

test("a drop through the stop loss closes the position on the next cycle", async () => {
  const { config, store, cleanup } = setup();
  try {
    const book = prices();
    const clients = fakeClients(book);
    const getter = replay(config, config.replayFile!);
    await runCycle(deps(config, store, clients, getter));
    assert.equal(deriveState(store.list()).simulatedPositions.length, 1);

    book.NVDAc = { bid: 118.0, ask: 118.8, nav: 125.96 }; // about 6% below the entry
    const second = await runCycle(deps(config, store, clients, getter));
    assert.equal(second.summary.exits, 1);
    assert.equal(second.summary.decisions, 0); // the same items are already seen
    assert.equal(second.summary.errors, 0);

    const sells = store.list({ types: ["trade"] }).filter((e) => e.payload.side === "sell");
    assert.equal(sells.length, 1);
    assert.match(String(sells[0]!.payload.reason), /stop_loss/);
    assert.equal(sells[0]!.payload.simulated, true);

    const state = deriveState(store.list());
    assert.equal(state.simulatedPositions.length, 0);
    assert.ok(state.realizedSimUsd < 0); // the loss is reported, not hidden
    assert.equal(state.losses, 1);
  } finally {
    cleanup();
  }
});

test("the kill switch stops research and trading but keeps the heartbeat", async () => {
  const { config, store, cleanup } = setup();
  try {
    const outcome = await runCycle(deps(config, store, fakeClients(prices()), replay(config, config.replayFile!), () => true));
    assert.equal(outcome.summary.killed, true);
    assert.equal(outcome.summary.researched, false);
    assert.equal(outcome.summary.decisions, 0);
    assert.equal(store.list({ types: ["decision", "trade", "payment", "risk_block"] }).length, 0);
    assert.equal(store.list({ types: ["cycle"] }).length, 1);
  } finally {
    cleanup();
  }
});

test("research pauses once the rolling x402 budget is spent", async () => {
  const { config, store, cleanup } = setup({ MAX_X402_DAILY_USD: "0.04" });
  try {
    let requests = 0;
    const counting: Getter = async (url) => {
      requests += 1;
      const payment: PaymentRecord = { url, serviceName: "Fake", network: "eip155:8453", amountUnits: "20000", amountUsdc: 0.02, txHash: `0x${"ab".repeat(32)}`, latencyMs: 1 };
      return { response: new Response(JSON.stringify({ results: [], news: [], earnings: [] }), { status: 200 }), payment };
    };
    const first = await runCycle(deps(config, store, fakeClients(prices()), counting));
    assert.equal(first.summary.errors, 0);
    assert.equal(first.summary.payments, 2); // $0.04 reached after two $0.02 requests
    assert.ok(Math.abs(first.summary.spentUsdc - 0.04) < 1e-9);
    assert.equal(requests, 2);
    assert.equal(store.list({ types: ["payment"] }).length, 2);

    const second = await runCycle(deps(config, store, fakeClients(prices()), counting));
    assert.equal(requests, 2); // nothing new is requested
    assert.equal(second.summary.researched, false);
    assert.match(String(store.list({ types: ["system"] }).at(-1)!.payload.message), /x402 budget reached/);
  } finally {
    cleanup();
  }
});

for (const [label, time, session] of [
  ["Monday overnight", "2026-12-14T07:00:00Z", "closed"],
  ["Tuesday regular trading", "2026-12-15T17:00:00Z", "regular"],
  ["Wednesday pre-market", "2026-12-16T12:00:00Z", "pre-market"],
  ["Thursday after-hours", "2026-12-17T22:00:00Z", "after-hours"],
  ["Friday regular open", "2026-12-18T14:30:00Z", "regular"],
  ["Saturday", "2026-12-12T17:00:00Z", "closed"],
  ["Sunday", "2026-12-13T17:00:00Z", "closed"],
  ["Christmas holiday", "2026-12-25T17:00:00Z", "closed"],
  ["summer regular trading", "2026-07-14T16:00:00Z", "regular"],
] as const) {
  test(`research and Base entry remain available during ${label}`, async () => {
    const { config, store, cleanup } = setup({ CLOCK_OVERRIDE: time });
    try {
      const base = replay(config, config.replayFile!);
      const getter: Getter = async (url, init) => {
        const result = await base(url, init);
        if (!url.includes("/reference/news?ticker=NVDA")) return result;
        const body = await result.response.json() as { results: Array<Record<string, unknown>> };
        // A sufficient news-only catalyst must work even when earnings are not polled on weekends.
        body.results[1]!.title = "SAMPLE: NVIDIA raises guidance on strong demand";
        return { ...result, response: new Response(JSON.stringify(body), { status: 200 }) };
      };
      const outcome = await runCycle(deps(config, store, fakeClients(prices(), config.clockOverride!), getter));
      assert.equal(outcome.view.clock.session, session);
      assert.equal(outcome.summary.usEquitiesOpen, session === "regular");
      assert.equal(outcome.summary.errors, 0);
      assert.equal(outcome.summary.researched, true);
      assert.equal(outcome.summary.decisions, 4);
      assert.equal(outcome.summary.entries, 1);
      const buy = store.list({ types: ["trade"] }).find((event) => event.payload.side === "buy");
      assert.equal(buy?.payload.ticker, "NVDAc");
      assert.equal(buy?.payload.simulated, true);
    } finally {
      cleanup();
    }
  });
}

test("research can still be explicitly disabled during regular US trading", async () => {
  const { config, store, cleanup } = setup({ CLOCK_OVERRIDE: "2026-12-15T17:00:00Z" });
  try {
    const getter: Getter = async () => { throw new Error("research must not fetch"); };
    const outcome = await runCycle(deps(config, store, fakeClients(prices()), getter), { research: false });
    assert.equal(outcome.summary.errors, 0);
    assert.equal(outcome.summary.researched, false);
    assert.equal(outcome.summary.decisions, 0);
    assert.equal(outcome.summary.entries, 0);
  } finally {
    cleanup();
  }
});

for (const minutes of [0, 30]) {
  test(`pre-open exit is ${minutes === 0 ? "disabled by default" : "available when explicitly configured"}`, async () => {
    const { config, store, cleanup } = setup({
      CLOCK_OVERRIDE: "2026-12-15T13:30:00Z", // Tuesday 08:30 ET
      ...(minutes > 0 ? { CLOSE_BEFORE_OPEN_MINUTES: String(minutes) } : {}),
    });
    try {
      assert.equal(config.limits.closeBeforeOpenMinutes, minutes);
      store.append("trade", {
        ticker: "NVDAc", side: "buy", qty: 0.02, priceUsd: 126.24,
        valueUsd: 0.02 * 126.24, simulated: true, reason: "entry",
      }, null, config.clockOverride!);
      config.clockOverride = new Date("2026-12-15T14:10:00Z"); // 09:10 ET
      const clients = fakeClients(prices(), config.clockOverride);
      const second = await runCycle(deps(config, store, clients, null), { research: false });
      assert.equal(second.summary.errors, 0);
      assert.equal(second.summary.exits, minutes === 0 ? 0 : 1);
      assert.equal(deriveState(store.list()).simulatedPositions.length, minutes === 0 ? 1 : 0);
      if (minutes > 0) {
        const sell = store.list({ types: ["trade"] }).find((event) => event.payload.side === "sell");
        assert.equal(sell?.payload.reason, "before_us_open");
      }
    } finally {
      cleanup();
    }
  });
}

test("without any data source the cycle still runs and says so", async () => {
  const { config, store, cleanup } = setup({ REPLAY_FILE: "" });
  try {
    const outcome = await runCycle(deps(config, store, fakeClients(prices()), null));
    assert.equal(outcome.summary.errors, 0);
    assert.equal(outcome.summary.decisions, 0);
    assert.match(String(store.list({ types: ["system"] })[0]!.payload.message), /no data source/);
  } finally {
    cleanup();
  }
});
