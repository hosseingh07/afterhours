import type { SnapshotEvent } from "@afterhours/db/snapshot";

/** Typed readers for the event payloads. Every field is optional at runtime: a missing one renders as "—", never crashes. */
type P = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = (v: unknown): P[] => (Array.isArray(v) ? v.filter((x): x is P => !!x && typeof x === "object" && !Array.isArray(x)) : []);

export interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

export interface PaymentBrief {
  serviceName: string;
  amountUsdc: number | null;
  txHash: string | null;
  url: string | null;
}

export interface SourceRef {
  type: string;
  source: string;
  title: string;
  publishedAt: string | null;
  url: string | null;
}

export interface DecisionView {
  ticker: string;
  stock: string;
  direction: "long" | "none";
  confidence: number;
  rationale: string;
  engine: string;
  trigger: string;
  outcome: string;
  blockRule: string | null;
  blockReason: string | null;
  simulated: boolean;
  sizeUsd: number | null;
  drivers: string[];
  nav: number | null;
  mark: number | null;
  gapPct: number | null;
  reference: string | null;
  session: string;
  checks: Check[];
  researchPayments: PaymentBrief[];
  sources: SourceRef[];
}

export function decisionView(event: SnapshotEvent): DecisionView {
  const p = event.payload;
  const market = (p.market ?? {}) as P;
  return {
    ticker: str(p.ticker),
    stock: str(p.stock),
    direction: p.direction === "long" ? "long" : "none",
    confidence: num(p.confidence) ?? 0,
    rationale: str(p.rationale),
    engine: str(p.engine),
    trigger: str(p.trigger),
    outcome: str(p.outcome),
    blockRule: strOrNull(p.blockRule),
    blockReason: strOrNull(p.blockReason),
    simulated: p.simulated === true,
    sizeUsd: num(p.sizeUsd),
    drivers: (Array.isArray(p.keyDrivers) ? p.keyDrivers : []).map((d) => str(d)).filter(Boolean),
    nav: num(market.nav),
    mark: num(market.mark),
    gapPct: num(market.gapPct),
    reference: strOrNull(market.reference),
    session: str(market.session),
    checks: list(p.checks).map((c) => ({ rule: str(c.rule), ok: c.ok === true, detail: str(c.detail) })),
    researchPayments: list(p.researchPayments).map((x) => ({
      serviceName: str(x.serviceName),
      amountUsdc: num(x.amountUsdc),
      txHash: strOrNull(x.txHash),
      url: strOrNull(x.url),
    })),
    sources: list(p.sources).map((x) => ({
      type: str(x.type),
      source: str(x.source),
      title: str(x.title),
      publishedAt: strOrNull(x.publishedAt ?? x.reportedAt),
      url: strOrNull(x.url),
    })),
  };
}

export interface TradeView {
  ticker: string;
  side: "buy" | "sell";
  qty: number;
  priceUsd: number;
  valueUsd: number;
  simulated: boolean;
  reason: string;
  txHash: string | null;
  approvalTxHash: string | null;
  impactPct: number | null;
  pool: string | null;
}

export function tradeView(event: SnapshotEvent): TradeView {
  const p = event.payload;
  return {
    ticker: str(p.ticker),
    side: p.side === "sell" ? "sell" : "buy",
    qty: num(p.qty) ?? 0,
    priceUsd: num(p.priceUsd) ?? 0,
    valueUsd: num(p.valueUsd) ?? 0,
    simulated: p.simulated === true,
    reason: str(p.reason),
    txHash: strOrNull(p.txHash) ?? event.tx_hash,
    approvalTxHash: strOrNull(p.approvalTxHash),
    impactPct: num(p.impactPct),
    pool: strOrNull(p.pool),
  };
}

export interface PaymentView {
  source: string;
  url: string;
  serviceName: string;
  amountUsdc: number;
  txHash: string | null;
  latencyMs: number | null;
}

export function paymentView(event: SnapshotEvent): PaymentView {
  const p = event.payload;
  return {
    source: str(p.source),
    url: str(p.url),
    serviceName: str(p.serviceName) || str(p.source),
    amountUsdc: num(p.amountUsdc) ?? 0,
    txHash: strOrNull(p.txHash) ?? event.tx_hash,
    latencyMs: num(p.latencyMs),
  };
}

export interface BlockView {
  rule: string;
  reason: string;
  ticker: string | null;
  decisionId: number | null;
  sizeUsd: number | null;
}

export function blockView(event: SnapshotEvent): BlockView {
  const p = event.payload;
  return { rule: str(p.rule), reason: str(p.reason), ticker: strOrNull(p.ticker), decisionId: num(p.decisionId), sizeUsd: num(p.sizeUsd) };
}

export interface CycleView {
  session: string;
  payments: number;
  spentUsdc: number;
  decisions: number;
  entries: number;
  exits: number;
  riskBlocks: number;
  errors: number;
  newItems: number;
  durationMs: number | null;
  killed: boolean;
  dryRun: boolean;
  researched: boolean;
}

export function cycleView(event: SnapshotEvent): CycleView {
  const p = event.payload;
  return {
    session: str(p.session),
    payments: num(p.payments) ?? 0,
    spentUsdc: num(p.spentUsdc) ?? 0,
    decisions: num(p.decisions) ?? 0,
    entries: num(p.entries) ?? 0,
    exits: num(p.exits) ?? 0,
    riskBlocks: num(p.riskBlocks) ?? 0,
    errors: num(p.errors) ?? 0,
    newItems: num(p.newItems) ?? 0,
    durationMs: num(p.durationMs),
    killed: p.killed === true,
    dryRun: p.dryRun === true,
    researched: p.researched === true,
  };
}

export function errorView(event: SnapshotEvent): { where: string; message: string } {
  return { where: str(event.payload.where), message: str(event.payload.message) };
}
