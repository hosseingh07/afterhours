import { z } from "zod";

/**
 * The contract between the agent and the public dashboard. The agent validates
 * every snapshot against this before writing it; the dashboard validates before rendering.
 * This file must stay browser-safe (it is imported by the web app).
 */

export const EventTypeSchema = z.enum(["payment", "decision", "trade", "risk_block", "error", "cycle", "system"]);

export const EventSchema = z.object({
  id: z.number(),
  ts: z.string(),
  type: EventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  tx_hash: z.string().nullable(),
});

const nullableNumber = z.number().nullable();
const nullableString = z.string().nullable();

export const TickerSchema = z.object({
  ticker: z.string(),
  stock: z.string(),
  name: z.string(),
  token: z.string(),
  navFeed: z.string(),
  nav: nullableNumber,
  navUpdatedAt: nullableString,
  navAgeSeconds: nullableNumber,
  spot: nullableNumber,
  bid: nullableNumber,
  ask: nullableNumber,
  mark: nullableNumber,
  spreadBps: nullableNumber,
  /** (mark − nav) / nav in percent. Positive means the token already trades above its reference value. */
  gapPct: nullableNumber,
  pool: nullableString,
  poolLiquidity: nullableString,
});

export const PositionSchema = z.object({
  ticker: z.string(),
  qty: z.number(),
  avgPrice: z.number(),
  costUsd: z.number(),
  mark: nullableNumber,
  valueUsd: nullableNumber,
  unrealizedUsd: nullableNumber,
  unrealizedPct: nullableNumber,
  openedAt: z.string(),
  simulated: z.boolean(),
  txHash: nullableString,
  ageHours: z.number(),
});

export const LimitsSchema = z.object({
  maxTradeUsd: z.number(),
  minTradeUsd: z.number(),
  maxDailyUsd: z.number(),
  maxOpenExposureUsd: z.number(),
  maxSlippageBps: z.number(),
  maxX402DailyUsd: z.number(),
  maxX402PerRequestUsd: z.number(),
  minConfidence: z.number(),
  stopLossPct: z.number(),
  takeProfitPct: z.number(),
  maxHoldHours: z.number(),
  maxChasePct: z.number(),
  maxPriceImpactPct: z.number(),
  maxSpreadBps: z.number(),
  dailyLossLimitUsd: z.number(),
  maxPositions: z.number(),
});

export const SnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  agent: z.object({
    name: z.string(),
    version: z.string(),
    mode: z.enum(["live", "dry-run"]),
    status: z.enum(["running", "stopped", "killed"]),
    lastCycleAt: nullableString,
    nextCycleAt: nullableString,
    wallet: nullableString,
    builderCode: nullableString,
    chain: z.string(),
    /** Human-readable description of the reasoning engine in use. */
    llm: z.string(),
  }),
  market: z.object({
    usEquitiesOpen: z.boolean(),
    session: z.string(),
    nowEt: z.string(),
    nextOpenEt: nullableString,
    nextCloseEt: nullableString,
  }),
  balances: z.object({
    usdc: nullableNumber,
    eth: nullableNumber,
  }),
  tickers: z.array(TickerSchema),
  positions: z.array(PositionSchema),
  pnl: z.object({
    realizedUsd: z.number(),
    realizedSimUsd: z.number(),
    unrealizedUsd: nullableNumber,
    unrealizedSimUsd: nullableNumber,
    totalUsd: nullableNumber,
    closedTrades: z.number(),
    wins: z.number(),
    losses: z.number(),
  }),
  spend: z.object({
    x402Last24hUsd: z.number(),
    x402TotalUsd: z.number(),
    payments: z.number(),
    tradedLast24hUsd: z.number(),
  }),
  limits: LimitsSchema,
  counts: z.object({
    decisions: z.number(),
    trades: z.number(),
    riskBlocks: z.number(),
    errors: z.number(),
    cycles: z.number(),
    noTrades: z.number(),
  }),
  events: z.array(EventSchema),
});

export type Snapshot = z.infer<typeof SnapshotSchema>;
export type SnapshotEvent = z.infer<typeof EventSchema>;
export type SnapshotTicker = z.infer<typeof TickerSchema>;
export type SnapshotPosition = z.infer<typeof PositionSchema>;
export type SnapshotLimits = z.infer<typeof LimitsSchema>;
