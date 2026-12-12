import { useState } from "react";
import type { SnapshotEvent } from "@afterhours/db/snapshot";
import { blockView, cycleView, decisionView, errorView, paymentView, tradeView } from "../events.ts";
import { ago, num, short, signedPct, usd } from "../format.ts";
import { Icon, Pill, ruleLabel, TxLink, type IconName, type Tone } from "./ui.tsx";

export type Filter = "all" | "decisions" | "trades" | "payments" | "blocks" | "system";

export const FILTERS: { id: Filter; label: string; test: (type: string) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "decisions", label: "Decisions", test: (t) => t === "decision" },
  { id: "trades", label: "Trades", test: (t) => t === "trade" },
  { id: "payments", label: "x402 payments", test: (t) => t === "payment" },
  { id: "blocks", label: "Risk blocks", test: (t) => t === "risk_block" },
  { id: "system", label: "Errors & cycles", test: (t) => t === "error" || t === "cycle" || t === "system" },
];

const META: Record<string, { icon: IconName; tone: Tone; label: string }> = {
  decision: { icon: "decision", tone: "info", label: "Decision" },
  trade: { icon: "trade", tone: "good", label: "Trade" },
  payment: { icon: "payment", tone: "violet", label: "x402 payment" },
  risk_block: { icon: "block", tone: "warn", label: "Risk block" },
  error: { icon: "error", tone: "bad", label: "Error" },
  cycle: { icon: "cycle", tone: "neutral", label: "Cycle" },
  system: { icon: "system", tone: "neutral", label: "System" },
};

export function Feed(props: { events: SnapshotEvent[]; now: number; freshIds: Set<number>; filter: Filter; onFilter: (f: Filter) => void }) {
  const { events, now, freshIds, filter, onFilter } = props;
  const visible = events.filter((e) => FILTERS.find((f) => f.id === filter)!.test(e.type)).reverse();
  return (
    <section className="panel feed">
      <div className="feed__head">
        <h2>Live feed</h2>
        <div className="chips" role="tablist" aria-label="Filter the feed">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} className={`chip ${filter === f.id ? "chip--on" : ""}`} onClick={() => onFilter(f.id)}>
              {f.label}
              <span className="chip__n">{events.filter((e) => f.test(e.type)).length}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="feed__list">
        {visible.length === 0 ? (
          <div className="empty">Nothing here yet{filter === "all" ? " — the agent has not run a cycle" : " for this filter"}.</div>
        ) : (
          visible.map((event) => <FeedItem key={event.id} event={event} now={now} fresh={freshIds.has(event.id)} />)
        )}
      </div>
    </section>
  );
}

function FeedItem({ event, now, fresh }: { event: SnapshotEvent; now: number; fresh: boolean }) {
  const meta = META[event.type] ?? META.system!;
  return (
    <article className={`feed-item ${fresh ? "feed-item--fresh" : ""}`}>
      <div className="feed-item__rail">
        <span className={`feed-item__icon feed-item__icon--${meta.tone}`}>
          <Icon name={meta.icon} />
        </span>
      </div>
      <div className="feed-item__body">
        <div className="feed-item__top">
          <span className={`type type--${meta.tone}`}>{meta.label}</span>
          <span className="feed-item__id">#{event.id}</span>
          <time className="feed-item__time" dateTime={event.ts} title={event.ts}>
            {ago(event.ts, now)}
          </time>
        </div>
        {event.type === "decision" && <DecisionBody event={event} />}
        {event.type === "trade" && <TradeBody event={event} />}
        {event.type === "payment" && <PaymentBody event={event} />}
        {event.type === "risk_block" && <BlockBody event={event} />}
        {event.type === "error" && <ErrorBody event={event} />}
        {event.type === "cycle" && <CycleBody event={event} />}
        {event.type === "system" && <p className="text">{String(event.payload.message ?? "")}</p>}
      </div>
    </article>
  );
}

function DecisionBody({ event }: { event: SnapshotEvent }) {
  const d = decisionView(event);
  const [open, setOpen] = useState(false);
  const long = d.direction === "long";
  return (
    <>
      <div className="feed-item__title">
        <span className="tk">{d.ticker || d.stock || "—"}</span>
        {long ? (
          <span className="verdict verdict--long">
            LONG <b>{Math.round(d.confidence * 100)}%</b>
          </span>
        ) : (
          <span className="verdict verdict--flat">NO TRADE</span>
        )}
        {d.outcome === "enter" && <Pill tone="good">{d.simulated ? "entered (simulated)" : "entered"}</Pill>}
        {d.outcome === "blocked" && (
          <Pill tone="warn" title={d.blockReason ?? undefined}>
            blocked · {ruleLabel(d.blockRule ?? "")}
          </Pill>
        )}
      </div>
      <p className="rationale">{d.rationale || "No rationale recorded."}</p>
      <div className="feed-item__meta">
        <span>
          engine <b>{d.engine || "—"}</b>
        </span>
        <span>
          trigger <b>{d.trigger || "—"}</b>
        </span>
        <span>
          token <b>${num(d.mark, 4)}</b>
        </span>
        <span>
          vs {d.reference || "reference"} <b className={((d.gapPct ?? 0) >= 0 ? "up" : "down")}>{signedPct(d.gapPct, 3)}</b>
        </span>
        <button className="link link--button" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide details" : "Evidence & checks"}
        </button>
      </div>
      {open && (
        <div className="details">
          {d.sources.length > 0 && (
            <>
              <h4>Evidence read</h4>
              <ul className="sources">
                {d.sources.map((s, i) => (
                  <li key={i}>
                    <span className="src">{s.source}</span> {s.url ? <a href={s.url} target="_blank" rel="noreferrer noopener" className="link">{s.title || s.url}</a> : <span>{s.title}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.drivers.length > 0 && (
            <>
              <h4>Key drivers</h4>
              <ul className="drivers">
                {d.drivers.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          <h4>Paid with x402</h4>
          {d.researchPayments.length === 0 ? (
            <p className="muted">No payment for this decision (replay or cached data).</p>
          ) : (
            <ul className="payments">
              {d.researchPayments.map((p, i) => (
                <li key={i}>
                  <span>
                    {usd(p.amountUsdc, 3)} → {p.serviceName || "data source"}
                  </span>
                  <TxLink hash={p.txHash} label="payment tx" />
                </li>
              ))}
            </ul>
          )}
          <h4>Risk gate</h4>
          <ul className="checks">
            {d.checks.length === 0 && <li className="muted">Not evaluated (no entry was requested).</li>}
            {d.checks.map((c, i) => (
              <li key={i} className={c.ok ? "ok" : "failed"}>
                <span className="checks__mark">{c.ok ? "✓" : "✕"}</span>
                <b>{ruleLabel(c.rule)}</b> <span className="muted">{c.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}


function TradeBody({ event }: { event: SnapshotEvent }) {
  const t = tradeView(event);
  return (
    <>
      <div className="feed-item__title">
        <span className={`verdict ${t.side === "buy" ? "verdict--long" : "verdict--sell"}`}>{t.side.toUpperCase()}</span>
        <span className="tk">
          {num(t.qty, 8)} {t.ticker || "—"}
        </span>
        <span className="muted">at</span>
        <span className="tk">${num(t.priceUsd, 4)}</span>
        <span className="muted">=</span>
        <span className="tk">{usd(t.valueUsd, 4)}</span>
        {t.simulated && <Pill tone="neutral">simulated</Pill>}
        {t.txHash && <Pill tone="live">on-chain</Pill>}
      </div>
      <p className="text">
        {t.reason}
        {t.impactPct !== null ? ` · price impact ${t.impactPct.toFixed(3)}%` : ""}
      </p>
      <div className="feed-item__meta">
        {t.txHash && (
          <span>
            tx <TxLink hash={t.txHash} label={short(t.txHash)} />
          </span>
        )}
        {t.approvalTxHash && (
          <span>
            approval <TxLink hash={t.approvalTxHash} label={short(t.approvalTxHash)} />
          </span>
        )}
        {t.pool && <span className="muted">Uniswap v3 pool {short(t.pool, 8, 6)}</span>}
      </div>
    </>
  );
}

function PaymentBody({ event }: { event: SnapshotEvent }) {
  const p = paymentView(event);
  return (
    <>
      <div className="feed-item__title">
        <span className="tk">Paid {usd(p.amountUsdc, 3)} USDC</span>
        <span className="muted">for</span>
        <span className="tk">{p.serviceName || p.source || "data"}</span>
        <Pill tone="violet">x402 · Base</Pill>
      </div>
      <div className="feed-item__meta">
        {p.url && <span className="muted feed-item__url">{p.url}</span>}
        {p.txHash && (
          <span>
            <TxLink hash={p.txHash} label={`tx ${short(p.txHash)}`} />
          </span>
        )}
        {p.latencyMs !== null && <span className="muted">{p.latencyMs} ms</span>}
      </div>
    </>
  );
}

function BlockBody({ event }: { event: SnapshotEvent }) {
  const b = blockView(event);
  return (
    <>
      <div className="feed-item__title">
        <span className="tk">{ruleLabel(b.rule)}</span>
        {b.ticker && <span className="muted">{b.ticker}</span>}
        {b.sizeUsd !== null && b.sizeUsd > 0 && <span className="muted">wanted {usd(b.sizeUsd)}</span>}
      </div>
      <p className="text">{b.reason}</p>
    </>
  );
}

function ErrorBody({ event }: { event: SnapshotEvent }) {
  const e = errorView(event);
  return (
    <>
      <div className="feed-item__title">
        <span className="tk">{e.where || "error"}</span>
      </div>
      <p className="text">{e.message}</p>
    </>
  );
}

function CycleBody({ event }: { event: SnapshotEvent }) {
  const c = cycleView(event);
  const bits = [
    c.session,
    `${c.payments} payment${c.payments === 1 ? "" : "s"} · ${usd(c.spentUsdc, 3)}`,
    `${c.newItems} new item${c.newItems === 1 ? "" : "s"}`,
    `${c.decisions} decision${c.decisions === 1 ? "" : "s"}`,
    `${c.entries} in / ${c.exits} out`,
    `${c.riskBlocks} block${c.riskBlocks === 1 ? "" : "s"}`,
    `${c.errors} error${c.errors === 1 ? "" : "s"}`,
  ];
  return (
    <div className="feed-item__title feed-item__title--wrap">
      {bits.map((x, i) => (
        <span key={i} className={x.includes("error") && !x.startsWith("0 error") ? "bad" : "muted"}>
          {x}
        </span>
      ))}
      {c.killed && <Pill tone="bad">kill switch on</Pill>}
      {!c.researched && !c.killed && <Pill tone="neutral">{c.dryRun ? "no research this cycle" : "research paused"}</Pill>}
    </div>
  );
}
