import { EVENT_TYPES, type Event, type EventType } from "./events.ts";

/**
 * Payload of a `trade` event. Amounts are what the wallet actually paid and received
 * (for live trades) or the on-chain quote (for simulated ones).
 */
export interface TradePayload {
  ticker: string;
  side: "buy" | "sell";
  /** Whole tokens. */
  qty: number;
  priceUsd: number;
  valueUsd: number;
  simulated: boolean;
  reason: string;
  decisionId?: number;
  txHash?: string | null;
  approvalTxHash?: string | null;
  pool?: string | null;
}

export interface Position {
  ticker: string;
  /** Whole tokens. */
  qty: number;
  costUsd: number;
  avgPrice: number;
  openedAt: string;
  simulated: boolean;
  txHash: string | null;
}

export interface DerivedState {
  /** Live positions. */
  positions: Position[];
  /** Positions opened by simulated (dry-run) trades. Kept apart so a demo never mixes with real money. */
  simulatedPositions: Position[];
  realizedUsd: number;
  realizedSimUsd: number;
  /** Realised P&L of sells over the trailing 24 hours (live trades only). */
  realizedLast24hUsd: number;
  closedTrades: number;
  wins: number;
  losses: number;
  /** Live buys over the trailing 24 hours. */
  tradedLast24hUsd: number;
  /** x402 payments over the trailing 24 hours. */
  x402Last24hUsd: number;
  x402TotalUsd: number;
  payments: number;
  counts: Record<EventType, number>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

interface Book {
  positions: Position[];
  realized: number;
  realizedWindow: number;
}

interface Stats {
  closed: number;
  wins: number;
  losses: number;
}

function applyTrade(book: Book, stats: Stats, event: Event, windowSince: number): void {
  const trade = event.payload as unknown as TradePayload;
  if (typeof trade.ticker !== "string" || (trade.side !== "buy" && trade.side !== "sell")) return;
  const qty = num(trade.qty);
  const valueUsd = num(trade.valueUsd);
  if (qty <= 0 || valueUsd <= 0) return;
  const inWindow = Date.parse(event.ts) >= windowSince;
  let position = book.positions.find((x) => x.ticker === trade.ticker);

  if (trade.side === "buy") {
    if (!position) {
      position = {
        ticker: trade.ticker,
        qty: 0,
        costUsd: 0,
        avgPrice: 0,
        openedAt: event.ts,
        simulated: trade.simulated === true,
        txHash: trade.txHash ?? null,
      };
      book.positions.push(position);
    }
    position.costUsd += valueUsd;
    position.qty += qty;
    position.avgPrice = position.qty > 0 ? position.costUsd / position.qty : 0;
    return;
  }

  if (!position || position.qty <= 0) return; // selling something the log never bought: nothing to realise
  const sold = Math.min(qty, position.qty);
  const cost = position.avgPrice * sold;
  const proceeds = (valueUsd / qty) * sold;
  const pnl = proceeds - cost;
  book.realized += pnl;
  if (inWindow) book.realizedWindow += pnl;
  stats.closed += 1;
  if (pnl >= 0) stats.wins += 1;
  else stats.losses += 1;
  position.qty -= sold;
  position.costUsd -= cost;
  if (position.qty <= 1e-9) book.positions.splice(book.positions.indexOf(position), 1);
}

/** Folds the whole event log into the current state. Pure: the same events always give the same state. */
export function deriveState(events: readonly Event[], now: Date = new Date()): DerivedState {
  const since = now.getTime() - DAY_MS;
  const counts = Object.fromEntries(EVENT_TYPES.map((type) => [type, 0])) as Record<EventType, number>;
  const live: Book = { positions: [], realized: 0, realizedWindow: 0 };
  const sim: Book = { positions: [], realized: 0, realizedWindow: 0 };
  const stats: Stats = { closed: 0, wins: 0, losses: 0 };
  let tradedLast24hUsd = 0;
  let x402Last24hUsd = 0;
  let x402TotalUsd = 0;
  let payments = 0;

  for (const event of events) {
    if (event.type in counts) counts[event.type] += 1;
    const ts = Date.parse(event.ts);
    if (event.type === "trade") {
      applyTrade(event.payload.simulated === true ? sim : live, stats, event, since);
      if (event.payload.simulated !== true && event.payload.side === "buy" && ts >= since) tradedLast24hUsd += num(event.payload.valueUsd);
    } else if (event.type === "payment") {
      const amount = num(event.payload.amountUsdc);
      payments += 1;
      x402TotalUsd += amount;
      if (ts >= since) x402Last24hUsd += amount;
    }
  }

  const round = (x: number) => Math.round(x * 1e8) / 1e8;
  const finish = (book: Book): Position[] =>
    book.positions.map((p) => ({ ...p, qty: round(p.qty), costUsd: round(p.costUsd), avgPrice: round(p.avgPrice) }));
  return {
    positions: finish(live),
    simulatedPositions: finish(sim),
    realizedUsd: round(live.realized),
    realizedSimUsd: round(sim.realized),
    realizedLast24hUsd: round(live.realizedWindow),
    closedTrades: stats.closed,
    wins: stats.wins,
    losses: stats.losses,
    tradedLast24hUsd: round(tradedLast24hUsd),
    x402Last24hUsd: round(x402Last24hUsd),
    x402TotalUsd: round(x402TotalUsd),
    payments,
    counts,
  };
}
