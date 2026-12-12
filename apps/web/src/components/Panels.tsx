import type { Snapshot, SnapshotLimits, SnapshotPosition, SnapshotTicker } from "@afterhours/db/snapshot";
import { clockEt, num, signedPct, signedUsd, usd } from "../format.ts";
import { AddressLink, Pill } from "./ui.tsx";

export function Kpis({ snapshot }: { snapshot: Snapshot }) {
  const { pnl, spend, counts, balances, market } = snapshot;
  const sim = snapshot.agent.mode === "dry-run";
  const total = sim ? pnl.realizedSimUsd + (pnl.unrealizedSimUsd ?? 0) : pnl.totalUsd;
  const realized = sim ? pnl.realizedSimUsd : pnl.realizedUsd;
  const unrealized = sim ? pnl.unrealizedSimUsd : pnl.unrealizedUsd;
  const cards = [
    {
      label: sim ? "Wallet (simulated)" : "Wallet",
      value: usd(balances.usdc, 2),
      unit: "USDC",
      sub: sim ? "pretend balance used by the risk gate" : balances.eth === null ? "balance not read" : `${num(balances.eth, 6)} ETH for gas`,
      tone: "neutral",
    },
    {
      label: sim ? "Trading P&L (simulated)" : "Trading P&L",
      value: signedUsd(total, 4),
      sub: `${signedUsd(realized, 4)} realized · ${signedUsd(unrealized, 4)} open`,
      tone: total === null ? "neutral" : total >= 0 ? "good" : "bad",
    },
    {
      label: "Research paid with x402",
      value: usd(spend.x402Last24hUsd, 4),
      sub: `${spend.payments} payment${spend.payments === 1 ? "" : "s"} · ${usd(spend.x402TotalUsd, 4)} all-time`,
      tone: "violet",
    },
    {
      label: "Decisions → trades",
      value: `${counts.decisions} → ${counts.trades}`,
      sub: `${counts.riskBlocks} blocked by risk gate · ${counts.noTrades} no-trade`,
      tone: "info",
    },
    {
      label: "US equities",
      value: market.usEquitiesOpen ? "Open" : "Closed",
      sub: market.nextOpenEt ? `next open ${clockEt(market.nextOpenEt)}` : "—",
      tone: market.usEquitiesOpen ? "warn" : "good",
    },
  ];
  return (
    <div className="kpis">
      {cards.map((c) => (
        <div key={c.label} className={`kpi kpi--${c.tone}`}>
          <div className="kpi__label">{c.label}</div>
          <div className={`kpi__value ${c.tone === "good" || c.tone === "bad" ? `kpi__value--${c.tone}` : ""}`}>
            {c.value}
            {c.unit && <span className="kpi__unit">{c.unit}</span>}
          </div>
          <div className="kpi__sub">{c.sub}</div>
        </div>
      ))}
    </div>
  );
}

export function Positions({ positions }: { positions: SnapshotPosition[] }) {
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Positions</h2>
        <span className="muted">{positions.length} open</span>
      </div>
      {positions.length === 0 ? (
        <div className="empty">No open position. The agent stays flat unless evidence clears every limit.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Token</th>
              <th className="r">Qty</th>
              <th className="r">Entry</th>
              <th className="r">Mark</th>
              <th className="r">Value</th>
              <th className="r">P&L</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <tr key={`${p.ticker}-${p.openedAt}`}>
                <td>
                  <span className="tk">{p.ticker}</span>
                  {p.simulated && <Pill tone="neutral">sim</Pill>}
                </td>
                <td className="r mono">{num(p.qty, 8)}</td>
                <td className="r mono">${num(p.avgPrice, 4)}</td>
                <td className="r mono">${num(p.mark, 4)}</td>
                <td className="r mono">{usd(p.valueUsd, 4)}</td>
                <td className={`r mono ${cls(p.unrealizedUsd)}`}>
                  {signedUsd(p.unrealizedUsd, 4)}
                  <span className="muted"> {signedPct(p.unrealizedPct, 2)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function Universe({ tickers }: { tickers: SnapshotTicker[] }) {
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Universe</h2>
        <span className="muted">token vs reference</span>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Token</th>
            <th className="r">Token price</th>
            <th className="r">Gap</th>
            <th className="r">NAV</th>
            <th className="r">Spread</th>
          </tr>
        </thead>
        <tbody>
          {tickers.map((t) => (
            <tr key={t.ticker}>
              <td>
                <a className="tk link" href={`https://basescan.org/token/${t.token}`} target="_blank" rel="noreferrer noopener" title={t.token}>
                  {t.ticker}
                </a>
              </td>
              <td className="r mono">{usd(t.mark, 4)}</td>
              <td className={`r mono ${cls(t.gapPct)}`}>{signedPct(t.gapPct, 3)}</td>
              <td className="r mono" title={t.navUpdatedAt ?? undefined}>
                {usd(t.nav, 4)}
                {t.navAgeSeconds !== null && t.navAgeSeconds > 3 * 3600 && <span className="muted"> · {Math.round(t.navAgeSeconds / 3600)}h</span>}
              </td>
              <td className="r mono">{t.spreadBps === null ? "—" : `${t.spreadBps} bps`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function RiskLimits({ limits }: { limits: SnapshotLimits }) {
  const rows: [string, string][] = [
    ["Max per trade", usd(limits.maxTradeUsd)],
    ["Max rolling 24h spend", usd(limits.maxDailyUsd)],
    ["Max open exposure", usd(limits.maxOpenExposureUsd)],
    ["Max positions", String(limits.maxPositions)],
    ["Max slippage", `${limits.maxSlippageBps} bps`],
    ["Max price impact", `${limits.maxPriceImpactPct}%`],
    ["Max pool spread", `${limits.maxSpreadBps} bps`],
    ["No chasing above", `+${limits.maxChasePct}%`],
    ["Min confidence", `${Math.round(limits.minConfidence * 100)}%`],
    ["Stop loss", `−${limits.stopLossPct}%`],
    ["Take profit", `+${limits.takeProfitPct}%`],
    ["Max holding time", `${limits.maxHoldHours} h`],
    ["24h loss limit", usd(limits.dailyLossLimitUsd)],
    ["x402 per rolling 24h", usd(limits.maxX402DailyUsd)],
    ["x402 per request", usd(limits.maxX402PerRequestUsd, 3)],
  ];
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Risk limits</h2>
        <Pill tone="good">enforced in code</Pill>
      </div>
      <dl className="kv">
        {rows.map(([k, v]) => (
          <div key={k} className="kv__row">
            <dt>{k}</dt>
            <dd className="mono">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="muted small">The model only returns a decision. This gate, plus the slippage guard at execution, decides whether anything moves.</p>
    </section>
  );
}

export function HowItWorks({ snapshot }: { snapshot: Snapshot }) {
  const steps = [
    ["01", "Watch", "US equities close. Tokenized stocks keep trading on Base, 24/7."],
    ["02", "Research", "The agent pays per request with x402 in USDC: news, filings, earnings surprises."],
    ["03", "Decide", "A reasoning model (or the built-in rules) returns a structured decision with its rationale. Every decision is logged, including “no trade”."],
    ["04", "Gate", "Deterministic code checks size, exposure, spread, price impact and “already moved?”."],
    ["05", "Trade", "A Uniswap v3 swap tagged with the Builder Code. Stop-loss, take-profit and time exits run every cycle."],
  ];
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>How it works</h2>
      </div>
      <ol className="steps">
        {steps.map(([n, title, text]) => (
          <li key={n}>
            <span className="steps__n">{n}</span>
            <span>
              <b>{title}</b>
              <span className="muted"> — {text}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="agentcard">
        <div>
          <span className="muted small">Agent wallet</span>
          <div>
            <AddressLink address={snapshot.agent.wallet} />
          </div>
        </div>
        <div>
          <span className="muted small">Builder Code</span>
          <div className="mono">{snapshot.agent.builderCode ?? "—"}</div>
        </div>
        <div>
          <span className="muted small">Reasoning</span>
          <div>{snapshot.agent.llm}</div>
        </div>
      </div>
    </section>
  );
}

function cls(value: number | null): string {
  if (value === null) return "";
  return value >= 0 ? "up" : "down";
}

