import fs from "node:fs";
import path from "node:path";
import { UNIVERSE } from "@afterhours/chain";
import { SnapshotSchema, deriveState, type Snapshot, type SnapshotPosition, type SnapshotTicker, type Store } from "@afterhours/db";
import { AGENT_NAME, AGENT_VERSION, type Config, type Limits } from "./config.ts";
import type { MarketView } from "./cycle.ts";
import { sessionLabel } from "./time.ts";

export type AgentStatus = "running" | "stopped" | "killed";

export interface SnapshotInput {
  config: Config;
  store: Store;
  view: MarketView | null;
  status: AgentStatus;
  nextCycleAt: string | null;
  llmName: string;
  walletAddress: string | null;
  builderCode: string | null;
  now?: Date;
}

const round = (x: number, digits = 6): number => Math.round(x * 10 ** digits) / 10 ** digits;

/** Builds the public snapshot from the event log plus the market view of the last cycle. */
export function buildSnapshot(input: SnapshotInput): Snapshot {
  const now = input.now ?? new Date();
  const { store, view, config } = input;
  const events = store.list();
  const state = deriveState(events, now);
  const clock = view?.clock ?? null;
  const markets = view?.markets ?? new Map();
  const references = view?.references ?? new Map();

  const tickers: SnapshotTicker[] = UNIVERSE.map((stock) => {
    const m = markets.get(stock.ticker);
    const reference = references.get(stock.ticker);
    const gapPct = m && m.mark !== null && reference?.price ? (m.mark / reference.price - 1) * 100 : null;
    return {
      ticker: stock.ticker,
      stock: stock.stock,
      name: stock.name,
      token: stock.address,
      navFeed: stock.navFeed,
      nav: m?.nav.price ?? null,
      navUpdatedAt: m?.nav.updatedAt?.toISOString() ?? null,
      navAgeSeconds: m?.nav.ageSeconds ?? null,
      spot: m?.spot ?? null,
      bid: m?.bid ?? null,
      ask: m?.ask ?? null,
      mark: m?.mark ?? null,
      spreadBps: m?.spreadBps ?? null,
      gapPct: gapPct === null ? null : round(gapPct, 4),
      pool: m?.pool ?? null,
      poolLiquidity: m?.poolLiquidity ?? null,
    };
  });

  const bidOf = (ticker: string): number | null => markets.get(ticker)?.bid ?? null;
  const toView = (p: { ticker: string; qty: number; costUsd: number; avgPrice: number; openedAt: string; simulated: boolean; txHash: string | null }): SnapshotPosition => {
    const mark = bidOf(p.ticker);
    const valueUsd = mark === null ? null : mark * p.qty;
    const unrealizedUsd = valueUsd === null ? null : valueUsd - p.costUsd;
    return {
      ticker: p.ticker,
      qty: round(p.qty, 8),
      avgPrice: round(p.avgPrice),
      costUsd: round(p.costUsd),
      mark: mark === null ? null : round(mark),
      valueUsd: valueUsd === null ? null : round(valueUsd),
      unrealizedUsd: unrealizedUsd === null ? null : round(unrealizedUsd),
      unrealizedPct: unrealizedUsd === null || p.costUsd <= 0 ? null : round((unrealizedUsd / p.costUsd) * 100, 3),
      openedAt: p.openedAt,
      simulated: p.simulated,
      txHash: p.txHash,
      ageHours: round((now.getTime() - Date.parse(p.openedAt)) / 3_600_000, 2),
    };
  };
  const liveViews = state.positions.map((p) => toView(p));
  const simViews = state.simulatedPositions.map((p) => toView(p));
  const sumUnrealized = (views: SnapshotPosition[]): number => views.reduce((sum, p) => sum + (p.unrealizedUsd ?? 0), 0);
  const unrealizedUsd = round(sumUnrealized(liveViews));
  const unrealizedSimUsd = round(sumUnrealized(simViews));

  const noTrades = events.filter((e) => e.type === "decision" && e.payload.outcome === "no_trade").length;
  const snapshot: Snapshot = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    agent: {
      name: AGENT_NAME,
      version: AGENT_VERSION,
      mode: config.dryRun ? "dry-run" : "live",
      status: input.status,
      lastCycleAt: [...events].reverse().find((e) => e.type === "cycle")?.ts ?? null,
      nextCycleAt: input.nextCycleAt,
      wallet: input.walletAddress,
      builderCode: input.builderCode,
      chain: "Base",
      llm: input.llmName,
    },
    market: {
      usEquitiesOpen: clock?.regularOpen ?? false,
      session: clock ? sessionLabel(clock) : "unknown",
      nowEt: clock?.nowEt ?? "",
      nextOpenEt: clock?.nextOpen?.toISOString() ?? null,
      nextCloseEt: clock?.nextClose?.toISOString() ?? null,
    },
    balances: { usdc: view?.balances.usdc ?? null, eth: view?.balances.eth ?? null },
    tickers,
    positions: [...liveViews, ...simViews],
    pnl: {
      realizedUsd: state.realizedUsd,
      realizedSimUsd: state.realizedSimUsd,
      unrealizedUsd,
      unrealizedSimUsd,
      totalUsd: round(state.realizedUsd + unrealizedUsd),
      closedTrades: state.closedTrades,
      wins: state.wins,
      losses: state.losses,
    },
    spend: {
      x402Last24hUsd: state.x402Last24hUsd,
      x402TotalUsd: state.x402TotalUsd,
      payments: state.payments,
      tradedLast24hUsd: state.tradedLast24hUsd,
    },
    limits: config.limits as Limits,
    counts: {
      decisions: state.counts.decision,
      trades: state.counts.trade,
      riskBlocks: state.counts.risk_block,
      errors: state.counts.error,
      cycles: state.counts.cycle,
      noTrades,
    },
    events: events.slice(-200),
  };
  return SnapshotSchema.parse(snapshot);
}

/** Writes the snapshot atomically: readers never see a half-written file. */
export function writeSnapshot(snapshot: Snapshot, dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "snapshot.json");
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(snapshot));
  fs.renameSync(temp, target);
  return target;
}
