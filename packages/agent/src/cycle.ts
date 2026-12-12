import { UNIVERSE, readNativeBalance, readStockMarket, readUsdcBalance, type StockMarket, type StockToken } from "@afterhours/chain";
import type { Clients } from "@afterhours/chain";
import { deriveState, type DerivedState, type Store } from "@afterhours/db";
import type { PaymentRecord } from "@afterhours/x402";
import { createRulesAnalyzer, type AnalysisContext, type Analyzer, type Decision } from "./analyzer.ts";
import type { Config } from "./config.ts";
import { executeTrade, ExecutionRejected, type ExecutedTrade } from "./executor.ts";
import { evaluateRisk, positionSize, type RiskVerdict } from "./risk.ts";
import { sources, type EarningsItem, type Getter, type NewsItem } from "./sources.ts";
import { etParts, etToUtc, isTradingDay, marketClock, sessionLabel, type MarketClock } from "./time.ts";

export interface ReferencePrice {
  price: number | null;
  kind: string;
  date: string | null;
}

export interface MarketView {
  clock: MarketClock;
  markets: Map<string, StockMarket>;
  balances: { usdc: number | null; eth: number | null };
  references: Map<string, ReferencePrice>;
}

export interface CycleSummary {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  session: string;
  usEquitiesOpen: boolean;
  payments: number;
  spentUsdc: number;
  newItems: number;
  decisions: number;
  entries: number;
  exits: number;
  riskBlocks: number;
  errors: number;
  killed: boolean;
  dryRun: boolean;
  researched: boolean;
}

export interface CycleOutcome {
  summary: CycleSummary;
  view: MarketView;
}

export interface CycleDeps {
  config: Config;
  store: Store;
  clients: Clients;
  /** Paid x402 fetch in live mode, a replay getter in dry-run, or null when there is nothing to read. */
  getter: Getter | null;
  /** Null when no reasoning model is configured: the transparent rules engine is used instead. */
  analyzer: Analyzer | null;
  isKilled: () => boolean;
}

export interface CycleOptions {
  /** Fetch every source now, ignoring the polling intervals. */
  force?: boolean;
  /** Re-analyse items this many minutes old, even if they were already seen. For demos and tests. */
  analyzeBackMinutes?: number;
  /** Set false to skip paid research entirely (price refresh and exit management still run). */
  research?: boolean;
}

interface Cache<T> {
  items: T[];
  fetchedAt: string;
  payment: PaymentRecord | null;
}

interface RefCache {
  data: { date: string; close: number | null; afterHours: number | null; preMarket: number | null } | null;
  fetchedAt: string;
  payment: PaymentRecord | null;
}

const keys = {
  news: (ticker: string) => `cache.news.${ticker}`,
  earnings: (ticker: string) => `cache.earnings.${ticker}`,
  ref: (ticker: string) => `cache.ref.${ticker}`,
};

const MINUTE_MS = 60_000;

function minutesSince(iso: string | undefined | null, now: Date): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const ms = now.getTime() - Date.parse(iso);
  return Number.isFinite(ms) ? ms / MINUTE_MS : Number.POSITIVE_INFINITY;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The most recent trading date whose extended session (to 20:00 ET) has fully finished. */
function lastCompletedSessionDate(now: Date): string {
  const p = etParts(now);
  let y = p.year;
  let m = p.month;
  let d = p.day;
  const stepBack = () => {
    const prev = new Date(Date.UTC(y, m, d - 1));
    y = prev.getUTCFullYear();
    m = prev.getUTCMonth();
    d = prev.getUTCDate();
  };
  if (!(isTradingDay(y, m, d) && p.hour * 60 + p.minute >= 1200)) stepBack();
  while (!isTradingDay(y, m, d)) stepBack();
  return `${y}-${pad(m + 1)}-${pad(d)}`;
}

/**
 * What the token price is compared against. The best reference is the stock's own
 * most recent traded price (pre-market, after-hours, close); the Chainlink NAV is the fallback.
 */
function pickReference(cache: RefCache | null, nav: number | null, clock: MarketClock, now: Date): ReferencePrice {
  const data = cache?.data;
  if (data) {
    const [y, m, d] = data.date.split("-").map(Number) as [number, number, number];
    const sessionEnd = etToUtc(y, m - 1, d, 20, 0);
    const closeTime = etToUtc(y, m - 1, d, 16, 0);
    const preMarketFresh = minutesSince(cache!.fetchedAt, now) < 150;
    if (clock.session === "pre-market" && data.preMarket && data.preMarket > 0 && preMarketFresh) {
      return { price: data.preMarket, kind: "pre-market stock price", date: data.date };
    }
    if (data.afterHours && data.afterHours > 0 && now.getTime() >= sessionEnd.getTime() && now.getTime() - sessionEnd.getTime() < 48 * 3_600_000) {
      return { price: data.afterHours, kind: "after-hours stock price", date: data.date };
    }
    if (data.close && data.close > 0 && now.getTime() >= closeTime.getTime()) {
      return { price: data.close, kind: "last stock close", date: data.date };
    }
  }
  return { price: nav && nav > 0 ? nav : null, kind: "Chainlink NAV (last published)", date: null };
}

function paymentBrief(payment: PaymentRecord | null | undefined): Record<string, unknown> | null {
  return payment ? { serviceName: payment.serviceName, amountUsdc: payment.amountUsdc, txHash: payment.txHash, url: payment.url } : null;
}

/** Removes the private key from any error text before it is written to the log. */
function scrub(message: string, secret: string | null): string {
  if (!secret) return message;
  const bare = secret.replace(/^0x/, "");
  return message.split(secret).join("0x<redacted>").split(bare).join("<redacted>");
}

export async function runCycle(deps: CycleDeps, options: CycleOptions = {}): Promise<CycleOutcome> {
  const { config, store, clients } = deps;
  const { limits, loop } = config;
  const startedAt = config.clockOverride ?? new Date();
  const t0 = Date.now();
  const clock = marketClock(startedAt);
  const killed = deps.isKilled();
  const summary: CycleSummary = {
    startedAt: startedAt.toISOString(),
    finishedAt: "",
    durationMs: 0,
    session: sessionLabel(clock),
    usEquitiesOpen: clock.regularOpen,
    payments: 0,
    spentUsdc: 0,
    newItems: 0,
    decisions: 0,
    entries: 0,
    exits: 0,
    riskBlocks: 0,
    errors: 0,
    killed,
    dryRun: config.dryRun,
    researched: false,
  };
  let spent = 0;

  const logError = (where: string, error: unknown) => {
    const message = scrub(error instanceof Error ? error.message : String(error), config.privateKey);
    store.append("error", { where, message });
    summary.errors += 1;
  };

  // ── 1. Prices, balances, state ────────────────────────────────────────────
  const markets = new Map<string, StockMarket>();
  await Promise.all(
    UNIVERSE.map(async (stock) => {
      try {
        markets.set(stock.ticker, await readStockMarket(clients.publicClient, stock, { now: startedAt, probeUsd: Math.max(2, limits.maxTradeUsd) }));
      } catch (error) {
        logError(`prices.${stock.ticker}`, error);
      }
    }),
  );

  let balances: MarketView["balances"] = { usdc: null, eth: null };
  if (clients.address) {
    try {
      const [usdc, native] = await Promise.all([
        readUsdcBalance(clients.publicClient, clients.address),
        readNativeBalance(clients.publicClient, clients.address),
      ]);
      balances = { usdc: usdc.usd, eth: native.eth };
    } catch (error) {
      logError("balances", error);
    }
  }

  // Dry-run has no wallet: give the risk gate a pretend balance so simulated trades can be exercised.
  if (config.dryRun && balances.usdc === null) balances = { usdc: config.dryRunWalletUsd, eth: null };

  const state = deriveState(store.list(), startedAt);
  const bidOf = (ticker: string): number | null => markets.get(ticker)?.bid ?? null;
  const openUnrealizedUsd = state.positions.reduce((sum, p) => {
    const bid = bidOf(p.ticker);
    return sum + (bid === null ? 0 : bid * p.qty - p.costUsd);
  }, 0);

  const references = new Map<string, ReferencePrice>();
  for (const stock of UNIVERSE) {
    const cache = store.setting<RefCache>(keys.ref(stock.ticker));
    references.set(stock.ticker, pickReference(cache, markets.get(stock.ticker)?.nav.price ?? null, clock, startedAt));
  }

  // ── 2. Exit management ────────────────────────────────────────────────────
  const closePosition = async (position: DerivedState["positions"][number], simulated: boolean, reason: string) => {
    const stock = UNIVERSE.find((s) => s.ticker === position.ticker);
    const market = markets.get(position.ticker);
    if (!stock || !market) return;
    try {
      const trade = await executeTrade(
        { clients, limits, dryRun: simulated ? true : config.dryRun },
        { stock, market, side: "sell", qty: position.qty, reason },
      );
      store.append("trade", { ...trade, decisionId: null }, trade.txHash);
      summary.exits += 1;
    } catch (error) {
      if (error instanceof ExecutionRejected) {
        store.append("risk_block", { rule: "exit_deferred", reason: error.message, ticker: position.ticker, simulated });
        summary.riskBlocks += 1;
      } else {
        logError(`exit.${position.ticker}`, error);
      }
    }
  };

  if (!killed) {
    for (const [book, simulated] of [
      [state.positions, false],
      [state.simulatedPositions, true],
    ] as const) {
      for (const position of book) {
        const bid = bidOf(position.ticker);
        if (bid === null) continue;
        const unrealizedPct = position.avgPrice > 0 ? (bid / position.avgPrice - 1) * 100 : 0;
        const ageHours = (startedAt.getTime() - Date.parse(position.openedAt)) / 3_600_000;
        const toOpen = clock.minutesToNextOpen;
        let reason: string | null = null;
        if (unrealizedPct <= -limits.stopLossPct) reason = `stop_loss (${unrealizedPct.toFixed(2)}%)`;
        else if (unrealizedPct >= limits.takeProfitPct) reason = `take_profit (+${unrealizedPct.toFixed(2)}%)`;
        else if (ageHours >= limits.maxHoldHours) reason = `time_exit (${ageHours.toFixed(1)}h held)`;
        else if (toOpen !== null && toOpen > 0 && toOpen <= limits.closeBeforeOpenMinutes) reason = "before_us_open";
        if (reason) await closePosition(position, simulated, reason);
      }
    }
  }

  // ── 3. Research (paid, only while US equities are closed) ─────────────────
  const budgetLeftUsd = (): number => Math.max(0, limits.maxX402DailyUsd - state.x402Last24hUsd - spent);
  const paid: Getter | null = deps.getter
    ? async (url, init) => {
        const result = await deps.getter!(url, init);
        const payment = result.payment;
        if (payment) {
          spent += payment.amountUsdc;
          summary.payments += 1;
          summary.spentUsdc = Math.round(spent * 1e6) / 1e6;
          store.append(
            "payment",
            {
              source: hostLabel(url),
              url: payment.url,
              serviceName: payment.serviceName,
              amountUsdc: payment.amountUsdc,
              txHash: payment.txHash,
              network: payment.network,
              latencyMs: payment.latencyMs,
            },
            payment.txHash,
          );
        }
        return result;
      }
    : null;

  const decide = async (
    stock: StockToken,
    input: { trigger: string; news: Cache<NewsItem> | null; earnings: Cache<EarningsItem> | null; itemIds: Array<{ source: string; id: string }> },
  ) => {
    const market = markets.get(stock.ticker);
    if (!market) return;
    const reference = references.get(stock.ticker) ?? { price: null, kind: null, date: null };
    const gapPct = market.mark !== null && reference.price ? (market.mark / reference.price - 1) * 100 : null;
    const position =
      state.positions.find((p) => p.ticker === stock.ticker) ?? state.simulatedPositions.find((p) => p.ticker === stock.ticker) ?? null;
    const bid = bidOf(stock.ticker);
    const context: AnalysisContext = {
      ticker: stock.ticker,
      name: stock.name,
      stock: stock.stock,
      now: startedAt,
      clock,
      market: {
        nav: market.nav.price,
        navAgeHours: market.nav.ageSeconds === null ? null : market.nav.ageSeconds / 3600,
        mark: market.mark,
        gapPct,
        refPrice: reference.price,
        refKind: reference.kind,
      },
      news: (input.news?.items ?? []).slice(0, 8),
      earnings: input.earnings?.items ?? null,
      position: position && bid !== null ? { qty: position.qty, avgPrice: position.avgPrice, unrealizedPct: position.avgPrice > 0 ? (bid / position.avgPrice - 1) * 100 : null } : null,
      limits,
    };

    const rules = createRulesAnalyzer();
    let decision: Decision;
    let engine: string;
    if (deps.analyzer) {
      try {
        decision = await deps.analyzer.analyze(context);
        engine = deps.analyzer.name;
      } catch (error) {
        logError(`model.${stock.ticker}`, error);
        decision = await rules.analyze(context);
        engine = `${rules.name}, model call failed`;
      }
    } else {
      decision = await rules.analyze(context);
      engine = rules.name;
    }

    const sizeUsd = decision.direction === "long" ? positionSize(decision.confidence, limits) : 0;
    let verdict: RiskVerdict | null = null;
    if (decision.direction === "long") {
      verdict = evaluateRisk({
        killed,
        usEquitiesOpen: clock.regularOpen,
        universe: UNIVERSE.map((s) => s.ticker),
        ticker: stock.ticker,
        direction: decision.direction,
        confidence: decision.confidence,
        sizeUsd,
        limits,
        tradedLast24hUsd: state.tradedLast24hUsd,
        openExposureUsd: state.positions.reduce((sum, p) => sum + p.costUsd, 0),
        openPositions: state.positions.length,
        hasPosition: state.positions.some((p) => p.ticker === stock.ticker),
        walletUsdc: balances.usdc,
        lossLast24hUsd: Math.max(0, -state.realizedLast24hUsd) + Math.max(0, -openUnrealizedUsd),
        market: {
          mark: market.mark,
          nav: market.nav.price,
          navAgeHours: market.nav.ageSeconds === null ? null : market.nav.ageSeconds / 3600,
          gapPct,
          spreadBps: market.spreadBps,
        },
      });
    }

    const decisionEvent = store.append("decision", {
      ticker: stock.ticker,
      stock: stock.stock,
      direction: decision.direction,
      confidence: Math.round(decision.confidence * 1000) / 1000,
      rationale: decision.rationale,
      keyDrivers: decision.keyDrivers ?? [],
      expectedMovePct: decision.expectedMovePct ?? null,
      engine,
      trigger: input.trigger,
      market: {
        nav: market.nav.price,
        mark: market.mark,
        gapPct: gapPct === null ? null : Math.round(gapPct * 10000) / 10000,
        reference: reference.kind,
        usEquitiesOpen: clock.regularOpen,
        session: clock.session,
      },
      sources: [
        ...(input.news?.items ?? []).slice(0, 5).map((n) => ({ type: "news", source: n.source, title: n.title, publishedAt: n.publishedAt, url: n.url })),
        ...(input.earnings?.items ?? []).slice(0, 2).map((e) => ({ type: "earnings", source: e.source, title: `${e.period} earnings`, reportedAt: e.reportedAt })),
      ],
      researchPayments: [paymentBrief(input.news?.payment), paymentBrief(input.earnings?.payment)].filter(Boolean),
      simulated: config.dryRun,
      outcome: verdict === null ? "no_trade" : verdict.ok ? "enter" : "blocked",
      blockRule: verdict && !verdict.ok ? verdict.rule : null,
      blockReason: verdict && !verdict.ok ? verdict.reason : null,
      sizeUsd,
      checks: verdict?.checks ?? [],
    });
    summary.decisions += 1;
    for (const item of input.itemIds) store.markSeen(item.source, item.id, startedAt);

    if (verdict === null || !verdict.ok) {
      if (verdict) {
        summary.riskBlocks += 1;
        store.append("risk_block", { rule: verdict.rule, reason: verdict.reason, ticker: stock.ticker, sizeUsd, confidence: decision.confidence, decisionId: decisionEvent.id });
      }
      return;
    }

    try {
      const trade = await executeTrade({ clients, limits, dryRun: config.dryRun }, { stock, market, side: "buy", sizeUsd, reason: `entry: ${input.trigger}` });
      store.append("trade", { ...trade, decisionId: decisionEvent.id }, trade.txHash);
      summary.entries += 1;
    } catch (error) {
      if (error instanceof ExecutionRejected) {
        summary.riskBlocks += 1;
        store.append("risk_block", { rule: "execution", reason: error.message, ticker: stock.ticker, sizeUsd, decisionId: decisionEvent.id });
      } else {
        logError(`entry.${stock.ticker}`, error);
      }
    }
  };

  const wantResearch = options.research !== false && !killed && !clock.regularOpen && clock.session !== "pre-market";
  if (wantResearch) {
    if (!paid) {
      store.append("system", { message: "no data source: set a wallet (live) or REPLAY_FILE (dry-run) to enable research" });
    } else if (budgetLeftUsd() <= 0) {
      store.append("system", { message: `x402 budget reached ($${limits.maxX402DailyUsd} per rolling 24h): research paused` });
    } else {
      summary.researched = true;
      const et = etParts(startedAt);
      const weekday = et.weekday >= 1 && et.weekday <= 5;
      const cutoff = startedAt.getTime() - (options.analyzeBackMinutes ?? loop.maxItemAgeMinutes) * MINUTE_MS;

      for (const stock of UNIVERSE) {
        if (budgetLeftUsd() <= 0) break;
        const newsKey = keys.news(stock.ticker);
        const earningsKey = keys.earnings(stock.ticker);
        const refKey = keys.ref(stock.ticker);
        let news = store.setting<Cache<NewsItem>>(newsKey);
        let earnings = store.setting<Cache<EarningsItem>>(earningsKey);
        let ref = store.setting<RefCache>(refKey);

        try {
          if (options.force || !news || minutesSince(news.fetchedAt, startedAt) >= loop.newsPollMinutes) {
            const result = await sources.massiveNews(paid, stock.stock);
            news = { items: result.items, fetchedAt: startedAt.toISOString(), payment: result.payment };
            store.setSetting(newsKey, news);
          }
        } catch (error) {
          logError(`news.${stock.ticker}`, error);
        }
        if (budgetLeftUsd() <= 0) break;

        if (weekday && (options.force || !earnings || minutesSince(earnings.fetchedAt, startedAt) >= loop.earningsPollMinutes)) {
          try {
            const result = await sources.fdEarnings(paid, stock.stock);
            earnings = { items: result.items, fetchedAt: startedAt.toISOString(), payment: result.payment };
            store.setSetting(earningsKey, earnings);
          } catch (error) {
            logError(`earnings.${stock.ticker}`, error);
          }
        }
        if (budgetLeftUsd() <= 0) break;

        const extended = clock.session === "after-hours";
        const refStale = !ref?.data || ref.data.date !== lastCompletedSessionDate(startedAt);
        if (options.force || refStale || (extended && minutesSince(ref!.fetchedAt, startedAt) >= loop.refPricePollMinutes)) {
          try {
            const result = await sources.openClose(paid, stock.stock, lastCompletedSessionDate(startedAt));
            const first = result.items[0];
            if (first) {
              ref = { data: { date: first.date, close: first.close, afterHours: first.afterHours, preMarket: first.preMarket }, fetchedAt: startedAt.toISOString(), payment: result.payment };
              store.setSetting(refKey, ref);
              references.set(stock.ticker, pickReference(ref, markets.get(stock.ticker)?.nav.price ?? null, clock, startedAt));
            }
          } catch (error) {
            logError(`reference.${stock.ticker}`, error);
          }
        }

        // A backfill run re-reads items it has already seen, so a demo can walk through recent history.
        const reanalyze = options.analyzeBackMinutes !== undefined;
        const freshNews = (news?.items ?? []).filter((n) => reanalyze || !store.seen("massive", n.id));
        const freshEarnings = (earnings?.items ?? []).filter((e) => reanalyze || !store.seen("fd-earnings", e.id));
        const recent = (x: { publishedAt?: string | null; reportedAt?: string | null; fetchedAt?: string }) =>
          Date.parse(x.publishedAt ?? x.reportedAt ?? news!.fetchedAt) >= cutoff;
        const analyzeNews = freshNews.filter(recent);
        const analyzeEarnings = freshEarnings.filter(recent);
        summary.newItems += analyzeNews.length + analyzeEarnings.length;
        if (analyzeNews.length === 0 && analyzeEarnings.length === 0) continue;

        await decide(stock, {
          trigger: analyzeEarnings.length > 0 ? "earnings" : "news",
          news,
          earnings,
          itemIds: [...analyzeNews.map((n) => ({ source: "massive" as const, id: n.id })), ...analyzeEarnings.map((e) => ({ source: "fd-earnings" as const, id: e.id }))],
        });
      }
    }
  }

  // ── 4. Heartbeat ──────────────────────────────────────────────────────────
  summary.durationMs = Date.now() - t0;
  summary.finishedAt = new Date(startedAt.getTime() + summary.durationMs).toISOString();
  store.append("cycle", { ...summary, limits: { maxTradeUsd: limits.maxTradeUsd, maxDailyUsd: limits.maxDailyUsd, maxOpenExposureUsd: limits.maxOpenExposureUsd, maxSlippageBps: limits.maxSlippageBps, maxX402DailyUsd: limits.maxX402DailyUsd } });
  return { summary, view: { clock, markets, balances, references } };
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
