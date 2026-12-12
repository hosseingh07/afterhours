import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Event, EventType } from "../src/events.ts";
import { deriveState } from "../src/derive.ts";
import { Store } from "../src/store.ts";
import { SnapshotSchema } from "../src/snapshot.ts";

const T0 = Date.parse("2026-12-12T03:00:00Z");
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const ev = (id: number, minutes: number, type: EventType, payload: Record<string, unknown>, tx: string | null = null): Event => ({ id, ts: at(minutes), type, payload, tx_hash: tx });

test("positions and realised P&L follow from the trade log", () => {
  const events = [
    ev(1, 0, "trade", { ticker: "NVDAc", side: "buy", qty: 0.02, priceUsd: 125, valueUsd: 2.5, simulated: false }),
    ev(2, 1, "trade", { ticker: "NVDAc", side: "buy", qty: 0.02, priceUsd: 150, valueUsd: 3.0, simulated: false }),
    ev(3, 2, "trade", { ticker: "NVDAc", side: "sell", qty: 0.03, priceUsd: 140, valueUsd: 4.2, simulated: false }, "0xsell"),
  ];
  const state = deriveState(events, new Date(T0 + 10 * 60_000));
  assert.equal(state.positions.length, 1);
  const position = state.positions[0]!;
  assert.equal(position.ticker, "NVDAc");
  assert.ok(Math.abs(position.qty - 0.01) < 1e-9);
  assert.equal(position.avgPrice, 137.5); // (2.5 + 3.0) / 0.04
  // Sold 0.03 at $140 against an average cost of $137.5.
  assert.ok(Math.abs(state.realizedUsd - (4.2 - 137.5 * 0.03)) < 1e-9);
  assert.equal(state.closedTrades, 1);
  assert.equal(state.wins, 1);
  assert.equal(state.tradedLast24hUsd, 5.5);
});

test("losses are reported as losses", () => {
  const events = [
    ev(1, 0, "trade", { ticker: "METAc", side: "buy", qty: 0.01, priceUsd: 680, valueUsd: 6.8, simulated: false }),
    ev(2, 30, "trade", { ticker: "METAc", side: "sell", qty: 0.01, priceUsd: 650, valueUsd: 6.5, simulated: false }),
  ];
  const state = deriveState(events, new Date(T0 + 60 * 60_000));
  assert.equal(state.positions.length, 0);
  assert.ok(Math.abs(state.realizedUsd + 0.3) < 1e-9);
  assert.equal(state.losses, 1);
  assert.ok(Math.abs(state.realizedLast24hUsd + 0.3) < 1e-9);
});

test("simulated trades never mix with real ones", () => {
  const events = [
    ev(1, 0, "trade", { ticker: "NVDAc", side: "buy", qty: 1, priceUsd: 100, valueUsd: 100, simulated: true }),
    ev(2, 1, "trade", { ticker: "AAPLc", side: "buy", qty: 1, priceUsd: 300, valueUsd: 300, simulated: false }),
  ];
  const state = deriveState(events, new Date(T0 + 5 * 60_000));
  assert.deepEqual(state.positions.map((p) => p.ticker), ["AAPLc"]);
  assert.deepEqual(state.simulatedPositions.map((p) => p.ticker), ["NVDAc"]);
  assert.equal(state.tradedLast24hUsd, 300); // only the real buy counts against the limit
});

test("spend counters use a rolling 24 hour window", () => {
  const events = [
    ev(1, 0, "payment", { amountUsdc: 0.01 }),
    ev(2, 30, "payment", { amountUsdc: 0.02 }),
    ev(3, 23 * 60, "payment", { amountUsdc: 0.01 }),
    ev(4, 25 * 60, "payment", { amountUsdc: 0.05 }),
  ];
  const state = deriveState(events, new Date(T0 + 26 * 3_600_000));
  assert.equal(state.payments, 4);
  assert.ok(Math.abs(state.x402TotalUsd - 0.09) < 1e-9);
  assert.ok(Math.abs(state.x402Last24hUsd - 0.06) < 1e-9); // the two oldest have rolled out of the window
  assert.equal(state.counts.payment, 4);
});

test("malformed trade events are ignored instead of corrupting the book", () => {
  const state = deriveState([
    ev(1, 0, "trade", { ticker: "X", side: "teleport", qty: 5 }),
    ev(2, 1, "trade", { ticker: "Y", side: "buy" }),
    ev(3, 2, "trade", { side: "sell", qty: 1 }),
    ev(4, 3, "trade", { ticker: "Z", side: "sell", qty: 1, valueUsd: 5 }), // never bought
  ], new Date(T0));
  assert.equal(state.positions.length, 0);
  assert.equal(state.closedTrades, 0);
  assert.equal(state.realizedUsd, 0);
});

test("Store appends, reads back and remembers seen items", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-store-"));
  try {
    const file = path.join(dir, "nested", "log.db");
    const store = new Store(file);
    const first = store.append("decision", { ticker: "NVDAc", direction: "long", nested: { ok: true } });
    assert.equal(first.id, 1);
    store.append("payment", { amountUsdc: 0.01 }, "0xtx");
    store.append("error", { where: "x" });
    assert.equal(store.count(), 3);
    assert.equal(store.count("payment"), 1);

    const all = store.list();
    assert.equal(all.length, 3);
    assert.deepEqual(all[0]!.payload, { ticker: "NVDAc", direction: "long", nested: { ok: true } });
    assert.equal(all[1]!.tx_hash, "0xtx");
    assert.deepEqual(store.tail(1).map((e) => e.id), [3]);
    assert.deepEqual(store.list({ types: ["payment"] }).map((e) => e.id), [2]);
    assert.deepEqual(store.list({ afterId: 2 }).map((e) => e.id), [3]);

    assert.equal(store.seen("massive", "a"), false);
    store.markSeen("massive", "a");
    assert.equal(store.seen("massive", "a"), true);
    store.markSeen("massive", "a");
    assert.equal(store.seen("massive", "a"), true);

    store.setSetting("ref", { close: 125.9 });
    assert.deepEqual(store.setting("ref"), { close: 125.9 });
    assert.equal(store.setting("missing"), null);

    // A BigInt (base units) is stored as a decimal string instead of throwing, so no paid result is lost.
    store.setSetting("paid", { amountUnits: 10_000n });
    assert.deepEqual(store.setting("paid"), { amountUnits: "10000" });
    store.append("payment", { amountUsdc: 0.01, amountUnits: 10_000n }, "0xbig");
    assert.deepEqual(store.list({ types: ["payment"] })[1]!.payload, { amountUsdc: 0.01, amountUnits: "10000" });
    assert.throws(() => store.append("bogus" as EventType), /Unknown event type/);
    store.close();

    // Reopening the same file keeps the log and continues the ids.
    const again = new Store(file);
    assert.equal(again.count(), 4);
    assert.equal(again.append("cycle").id, 5);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the snapshot contract validates a minimal snapshot and rejects a broken one", () => {
  const ok = SnapshotSchema.safeParse({
    schemaVersion: 1,
    generatedAt: at(0),
    agent: { name: "AfterHours", version: "0.1.0", mode: "dry-run", status: "stopped", lastCycleAt: null, nextCycleAt: null, wallet: null, builderCode: null, chain: "Base", llm: "rules" },
    market: { usEquitiesOpen: false, session: "closed", nowEt: "Sat 03:00 ET", nextOpenEt: null, nextCloseEt: null },
    balances: { usdc: 25, eth: null },
    tickers: [],
    positions: [],
    pnl: { realizedUsd: 0, realizedSimUsd: 0, unrealizedUsd: 0, unrealizedSimUsd: 0, totalUsd: 0, closedTrades: 0, wins: 0, losses: 0 },
    spend: { x402Last24hUsd: 0, x402TotalUsd: 0, payments: 0, tradedLast24hUsd: 0 },
    limits: {
      maxTradeUsd: 3,
      minTradeUsd: 1,
      maxDailyUsd: 10,
      maxOpenExposureUsd: 6,
      maxSlippageBps: 100,
      maxX402DailyUsd: 3,
      maxX402PerRequestUsd: 0.05,
      minConfidence: 0.7,
      stopLossPct: 3,
      takeProfitPct: 4,
      maxHoldHours: 10,
      maxChasePct: 1.5,
      maxPriceImpactPct: 0.75,
      maxSpreadBps: 150,
      dailyLossLimitUsd: 5,
      maxPositions: 2,
    },
    counts: { decisions: 0, trades: 0, riskBlocks: 0, errors: 0, cycles: 0, noTrades: 0 },
    events: [{ id: 1, ts: at(0), type: "cycle", payload: {}, tx_hash: null }],
  });
  assert.equal(ok.success, true);
  assert.equal(SnapshotSchema.safeParse({}).success, false);
  const minimal = ok.data!;
  assert.equal(SnapshotSchema.safeParse({ ...minimal, events: [{ id: 1, ts: at(0), type: "nonsense" }] }).success, false);
});
