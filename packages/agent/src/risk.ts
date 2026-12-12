import type { Decision } from "./analyzer.ts";
import type { Limits } from "./config.ts";
import { STOCK_DECIMALS, USDC_DECIMALS } from "@afterhours/chain";

export interface RiskCheck {
  rule: string;
  ok: boolean;
  detail: string;
}

export type RiskVerdict = { ok: true; checks: RiskCheck[] } | { ok: false; rule: string; reason: string; checks: RiskCheck[] };

export interface RiskMarket {
  mark: number | null;
  nav: number | null;
  navAgeHours: number | null;
  /** (mark − reference price) / reference in percent. */
  gapPct: number | null;
  spreadBps: number | null;
}

export interface RiskInput {
  killed: boolean;
  usEquitiesOpen: boolean;
  universe: readonly string[];
  ticker: string;
  direction: Decision["direction"];
  confidence: number;
  sizeUsd: number;
  limits: Limits;
  tradedLast24hUsd: number;
  openExposureUsd: number;
  openPositions: number;
  hasPosition: boolean;
  walletUsdc: number | null;
  /** Loss (realised in the last 24h plus open) as a positive number of dollars. */
  lossLast24hUsd: number;
  market: RiskMarket;
}

/** Trade size in USD: full size at confidence 1, half size at the threshold. */
export function positionSize(confidence: number, limits: Limits): number {
  const span = 1 - limits.minConfidence;
  const t = span <= 0 ? 1 : Math.min(1, Math.max(0, (confidence - limits.minConfidence) / span));
  const size = Math.min(limits.maxTradeUsd, limits.maxTradeUsd * (0.5 + 0.5 * t));
  return Math.round(size * 100) / 100;
}

const r2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : "n/a");
const r3 = (x: number): string => (Number.isFinite(x) ? x.toFixed(3) : "n/a");

/**
 * The deterministic risk gate. The reasoning model has no say here: every rule is
 * checked against numbers read from the wallet, the chain and the event log.
 */
export function evaluateRisk(input: RiskInput): RiskVerdict {
  const { limits } = input;
  const checks: RiskCheck[] = [];
  const pass = (rule: string, detail: string) => checks.push({ rule, ok: true, detail });
  const fail = (rule: string, reason: string, detail: string): RiskVerdict => {
    checks.push({ rule, ok: false, detail });
    return { ok: false, rule, reason, checks };
  };
  const m = input.market;

  if (input.killed) return fail("kill_switch", "the kill switch is on: the agent does not transact", "kill switch active");
  pass("kill_switch", "kill switch off");

  if (input.usEquitiesOpen) return fail("us_market_open", "entries are only allowed while US equities are closed", "regular session open");
  pass("us_market_open", "US equities closed");

  if (!input.universe.includes(input.ticker)) return fail("ticker_not_whitelisted", `${input.ticker} is not in the agent's universe`, input.ticker);
  pass("ticker_not_whitelisted", input.ticker);

  if (input.direction !== "long") return fail("direction", "the decision does not call for a long position (shorting is not supported)", input.direction);
  pass("direction", "long");

  if (!(input.confidence >= limits.minConfidence)) {
    return fail("min_confidence", `confidence ${r3(input.confidence)} is below the minimum ${r3(limits.minConfidence)}`, `${r3(input.confidence)} < ${r3(limits.minConfidence)}`);
  }
  pass("min_confidence", r3(input.confidence));

  if (input.sizeUsd < limits.minTradeUsd) {
    return fail("min_trade_size", `trade size $${r2(input.sizeUsd)} is below the minimum $${r2(limits.minTradeUsd)}`, r2(input.sizeUsd));
  }
  if (input.sizeUsd > limits.maxTradeUsd) {
    return fail("max_trade_size", `trade size $${r2(input.sizeUsd)} exceeds the per-trade maximum $${r2(limits.maxTradeUsd)}`, r2(input.sizeUsd));
  }
  pass("max_trade_size", `$${r2(input.sizeUsd)} of $${r2(limits.maxTradeUsd)} allowed per trade`);

  const tradedAfter = input.tradedLast24hUsd + input.sizeUsd;
  if (tradedAfter > limits.maxDailyUsd) {
    return fail("max_daily_spend", `$${r2(tradedAfter)} would exceed the rolling 24h limit of $${r2(limits.maxDailyUsd)}`, `${r2(input.tradedLast24hUsd)} already traded`);
  }
  pass("max_daily_spend", `$${r2(tradedAfter)} of $${r2(limits.maxDailyUsd)} rolling 24h`);

  const exposureAfter = input.openExposureUsd + input.sizeUsd;
  if (exposureAfter > limits.maxOpenExposureUsd) {
    return fail("max_open_exposure", `$${r2(exposureAfter)} open would exceed the exposure limit of $${r2(limits.maxOpenExposureUsd)}`, `${r2(input.openExposureUsd)} already open`);
  }
  pass("max_open_exposure", `$${r2(exposureAfter)} of $${r2(limits.maxOpenExposureUsd)}`);

  if (input.hasPosition) return fail("one_position_per_ticker", `a position in ${input.ticker} is already open`, input.ticker);
  if (input.openPositions >= limits.maxPositions) {
    return fail("max_positions", `${input.openPositions} positions open, the limit is ${limits.maxPositions}`, String(input.openPositions));
  }
  pass("max_positions", `${input.openPositions + 1} of ${limits.maxPositions}`);

  if (input.walletUsdc === null) return fail("wallet_balance", "wallet balance unknown", "no wallet");
  if (input.walletUsdc < input.sizeUsd) {
    return fail("wallet_balance", `wallet holds $${r2(input.walletUsdc)} USDC, trade needs $${r2(input.sizeUsd)}`, r2(input.walletUsdc));
  }
  pass("wallet_balance", `$${r2(input.walletUsdc)} USDC`);

  if (input.lossLast24hUsd > limits.dailyLossLimitUsd) {
    return fail("daily_loss_limit", `24h loss of $${r2(input.lossLast24hUsd)} exceeds the limit of $${r2(limits.dailyLossLimitUsd)}`, r2(input.lossLast24hUsd));
  }
  pass("daily_loss_limit", `24h loss $${r2(input.lossLast24hUsd)} of $${r2(limits.dailyLossLimitUsd)} allowed`);

  if (m.nav === null) return fail("nav_missing", "no NAV available for this token", "n/a");
  if (m.navAgeHours !== null && m.navAgeHours > limits.navMaxStaleHours) {
    return fail("nav_stale", `NAV is ${r2(m.navAgeHours)}h old (limit ${r2(limits.navMaxStaleHours)}h)`, `${r2(m.navAgeHours)}h`);
  }
  pass("nav_fresh", `NAV $${r3(m.nav)}, ${m.navAgeHours === null ? "age unknown" : `${r2(m.navAgeHours)}h old`}`);

  if (m.mark === null) return fail("no_market_price", "the pool did not return a price", "n/a");
  if (m.spreadBps === null || m.spreadBps > limits.maxSpreadBps) {
    return fail("max_spread", `pool spread ${m.spreadBps ?? "n/a"} bps exceeds the limit of ${limits.maxSpreadBps} bps`, `${m.spreadBps ?? "n/a"} bps`);
  }
  pass("max_spread", `${m.spreadBps} bps`);

  if (m.gapPct === null) return fail("reference_missing", "no reference price to compare the token price against", "n/a");
  if (m.gapPct > limits.maxChasePct) {
    return fail("no_chasing", `the token already trades ${r3(m.gapPct)}% above its reference (limit ${r3(limits.maxChasePct)}%): the move has happened`, `${r3(m.gapPct)}%`);
  }
  pass("no_chasing", `token at ${r3(m.gapPct)}% vs reference`);

  return { ok: true, checks };
}

/** Minimum amount to receive: the quote minus the slippage budget. */
export function applySlippage(amountOut: bigint, bps: number): bigint {
  return amountOut - (amountOut * BigInt(Math.max(0, Math.floor(bps)))) / 10_000n;
}

export type QuoteAssessment =
  | { ok: true; reason: null; execPrice: number; impactPct: number }
  | { ok: false; reason: string; execPrice: number; impactPct: number };

/**
 * Rejects a quote whose execution price is worse than the mark allows.
 * Buys must not pay more than mark × (1 + limit); sells must not receive less than mark × (1 − limit).
 */
export function assessQuote(params: {
  side: "buy" | "sell";
  amountIn: bigint;
  amountOut: bigint;
  mark: number;
  maxImpactPct: number;
}): QuoteAssessment {
  const fail = (reason: string): QuoteAssessment => ({ ok: false, reason, execPrice: Number.NaN, impactPct: Number.NaN });
  if (params.amountIn <= 0n || params.amountOut <= 0n) return fail("quote returned zero: no liquidity for this size");
  const usdc = Number(params.side === "buy" ? params.amountIn : params.amountOut) / 10 ** USDC_DECIMALS;
  const tokens = Number(params.side === "buy" ? params.amountOut : params.amountIn) / 10 ** STOCK_DECIMALS;
  if (!(usdc > 0) || !(tokens > 0)) return fail("quote amounts are too small to price");
  const execPrice = usdc / tokens;
  if (!(params.mark > 0) || !Number.isFinite(params.mark)) return fail("no pool mark to compare the quote against");
  const impactPct = ((params.side === "buy" ? execPrice - params.mark : params.mark - execPrice) / params.mark) * 100;
  if (impactPct > params.maxImpactPct) {
    return fail(
      `${params.side} would execute at $${execPrice.toFixed(4)} vs mark $${params.mark.toFixed(4)} (${impactPct.toFixed(3)}% impact, limit ${params.maxImpactPct}%): slippage too high`,
    );
  }
  return { ok: true, reason: null, execPrice, impactPct };
}
