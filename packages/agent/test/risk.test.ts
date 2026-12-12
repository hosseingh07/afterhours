import assert from "node:assert/strict";
import test from "node:test";
import { applySlippage, assessQuote, evaluateRisk, positionSize, type RiskInput } from "../src/risk.ts";
import type { Limits } from "../src/config.ts";

const limits: Limits = {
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
  navMaxStaleHours: 96,
  closeBeforeOpenMinutes: 30,
};

const baseline: RiskInput = {
  killed: false,
  usEquitiesOpen: false,
  universe: ["NVDAc", "AAPLc"],
  ticker: "NVDAc",
  direction: "long",
  confidence: 0.9,
  sizeUsd: 2.5,
  limits,
  tradedLast24hUsd: 0,
  openExposureUsd: 0,
  openPositions: 0,
  hasPosition: false,
  walletUsdc: 20,
  lossLast24hUsd: 0,
  market: { mark: 126, nav: 126, navAgeHours: 1, gapPct: 0.1, spreadBps: 60 },
};

test("a clean entry passes every check", () => {
  const verdict = evaluateRisk(baseline);
  assert.equal(verdict.ok, true);
  assert.ok(verdict.checks.length >= 12);
  assert.ok(verdict.checks.every((c) => c.ok));
});

test("US equity market hours do not block Base entries or bypass risk limits", () => {
  const openMarket = { ...baseline, usEquitiesOpen: true };
  assert.equal(evaluateRisk(openMarket).ok, true);
  const blocked = evaluateRisk({ ...openMarket, confidence: 0.69 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.rule, "min_confidence");
});

test("each limit blocks exactly when it is breached", () => {
  const blocked = (patch: Partial<RiskInput>, market: Partial<RiskInput["market"]> = {}) => {
    const verdict = evaluateRisk({ ...baseline, ...patch, market: { ...baseline.market, ...market } });
    assert.equal(verdict.ok, false, `expected a block for ${JSON.stringify(patch)}${JSON.stringify(market)}`);
    return verdict as Extract<typeof verdict, { ok: false }>;
  };

  assert.equal(blocked({ killed: true }).rule, "kill_switch");
  assert.equal(blocked({ ticker: "TSLAc" }).rule, "ticker_not_whitelisted");
  assert.equal(blocked({ direction: "none" }).rule, "direction");
  assert.equal(blocked({ confidence: 0.69 }).rule, "min_confidence");
  assert.equal(blocked({ sizeUsd: 0.5 }).rule, "min_trade_size");
  assert.equal(blocked({ sizeUsd: 3.01 }).rule, "max_trade_size");
  assert.equal(blocked({ tradedLast24hUsd: 8 }).rule, "max_daily_spend");
  assert.equal(blocked({ openExposureUsd: 4 }).rule, "max_open_exposure");
  assert.equal(blocked({ hasPosition: true }).rule, "one_position_per_ticker");
  assert.equal(blocked({ openPositions: 2, ticker: "AAPLc" }).rule, "max_positions");
  assert.equal(blocked({ walletUsdc: 2 }).rule, "wallet_balance");
  assert.equal(blocked({ walletUsdc: null }).rule, "wallet_balance");
  assert.equal(blocked({ lossLast24hUsd: 5.5 }).rule, "daily_loss_limit");
  assert.equal(blocked({}, { nav: null }).rule, "nav_missing");
  assert.equal(blocked({}, { navAgeHours: 200 }).rule, "nav_stale");
  assert.equal(blocked({}, { mark: null }).rule, "no_market_price");
  assert.equal(blocked({}, { spreadBps: 400 }).rule, "max_spread");
  assert.equal(blocked({}, { gapPct: null }).rule, "reference_missing");
  assert.equal(blocked({}, { gapPct: 2 }).rule, "no_chasing");
});

test("the kill switch wins over everything and nothing passes with it on", () => {
  const verdict = evaluateRisk({ ...baseline, killed: true, confidence: 1, sizeUsd: 1 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.rule, "kill_switch");
  assert.equal(verdict.checks.length, 1);
});

test("boundaries are inclusive: a trade exactly at a limit is allowed", () => {
  assert.equal(evaluateRisk({ ...baseline, sizeUsd: 3 }).ok, true);
  assert.equal(evaluateRisk({ ...baseline, confidence: 0.7 }).ok, true);
  assert.equal(evaluateRisk({ ...baseline, tradedLast24hUsd: 7, sizeUsd: 3 }).ok, true);
  assert.equal(evaluateRisk({ ...baseline, market: { ...baseline.market, gapPct: 1.5 } }).ok, true);
  assert.equal(evaluateRisk({ ...baseline, walletUsdc: 2.5 }).ok, true);
});

test("position size grows with confidence and never leaves the configured band", () => {
  assert.equal(positionSize(0.7, limits), 1.5); // half size at the threshold
  assert.equal(positionSize(1, limits), 3); // full size when certain
  assert.equal(positionSize(0.85, limits), 2.25);
  assert.equal(positionSize(0.1, limits), 1.5); // below the threshold the gate blocks anyway
  assert.equal(positionSize(5, limits), 3);
});

test("slippage budget is subtracted from the quote", () => {
  assert.equal(applySlippage(10_000n, 100), 9_900n);
  assert.equal(applySlippage(10_000n, 0), 10_000n);
  assert.equal(applySlippage(10_000n, -50), 10_000n); // a negative budget is treated as zero
});

test("a quote worse than the impact limit is rejected", () => {
  const mark = 126;
  const fairTokens = BigInt(Math.floor((2 / mark) * 1e8)); // what 2 USDC buys at the mark

  const fair = assessQuote({ side: "buy", amountIn: 2_000_000n, amountOut: fairTokens, mark, maxImpactPct: 0.75 });
  assert.equal(fair.ok, true);
  assert.ok(fair.impactPct < 0.01);

  const overpriced = assessQuote({ side: "buy", amountIn: 2_000_000n, amountOut: (fairTokens * 990n) / 1000n, mark, maxImpactPct: 0.75 });
  assert.equal(overpriced.ok, false); // paying about 1% over the mark
  assert.match(overpriced.reason, /slippage too high/);

  const underpriced = assessQuote({ side: "sell", amountIn: fairTokens, amountOut: 1_970_000n, mark, maxImpactPct: 0.75 });
  assert.equal(underpriced.ok, false); // receiving about 1.5% under the mark
  const acceptable = assessQuote({ side: "sell", amountIn: fairTokens, amountOut: 1_995_000n, mark, maxImpactPct: 0.75 });
  assert.equal(acceptable.ok, true);
});

test("degenerate quotes never pass", () => {
  const zero = assessQuote({ side: "buy", amountIn: 2_000_000n, amountOut: 0n, mark: 126, maxImpactPct: 0.75 });
  assert.equal(zero.ok, false);
  assert.match(zero.reason!, /no liquidity/);
  const noMark = assessQuote({ side: "buy", amountIn: 2_000_000n, amountOut: 1_000_000n, mark: Number.NaN, maxImpactPct: 0.75 });
  assert.equal(noMark.ok, false);
});
