import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSnapshot, type LoadState } from "./api.ts";
import { Feed, type Filter } from "./components/Feed.tsx";
import { HowItWorks, Kpis, Positions, RiskLimits, Universe } from "./components/Panels.tsx";
import { Dot, Pill } from "./components/ui.tsx";
import { ago, clockEt } from "./format.ts";

export default function App() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>("all");
  const seen = useRef<Set<number> | null>(null);
  const [freshIds, setFreshIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const next = await fetchSnapshot();
      if (!alive) return;
      setNow(Date.now());
      setState((prev) => {
        if (next.status === "ok" && prev.status === "ok" && prev.snapshot.generatedAt === next.snapshot.generatedAt) return prev;
        return next;
      });
    };
    void tick();
    const id = setInterval(() => void tick(), 10_000);
    const clock = setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      alive = false;
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);

  // Highlight events that arrived after the first load.
  useEffect(() => {
    if (state.status !== "ok") return;
    const ids = state.snapshot.events.map((e) => e.id);
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const fresh = new Set(ids.filter((id) => !seen.current!.has(id)));
    if (fresh.size > 0) {
      seen.current = new Set(ids);
      setFreshIds(fresh);
      const timer = setTimeout(() => setFreshIds(new Set()), 8000);
      return () => clearTimeout(timer);
    }
  }, [state]);

  const snapshot = state.status === "ok" ? state.snapshot : null;
  const errorMessage = state.status === "error" ? state.message : null;
  const overdue = useMemo(() => {
    if (!snapshot || snapshot.agent.status !== "running" || !snapshot.agent.nextCycleAt) return null;
    const lateBy = now - Date.parse(snapshot.agent.nextCycleAt);
    return lateBy > 3 * 60_000 ? lateBy : null;
  }, [snapshot, now]);

  return (
    <div className="page">
      <div className="compliance">Coinbase Tokenized Stocks are not available to US persons. Experimental software — nothing here is investment advice.</div>

      <header className="hero">
        <img className="hero__logo" src="./logo.jpeg" alt="AfterHours agent logo" width={96} height={96} />
        <div className="hero__text">
          <h1>AfterHours</h1>
          <p>
            An autonomous agent with a public wallet on <b>Base</b>. It <b>pays for its own research with x402</b>, trades tokenized stocks while US markets are
            closed, and publishes every payment, decision and trade.
          </p>
        </div>
        <div className="hero__pills">
          <Pill tone={snapshot?.agent.mode === "live" ? "live" : "neutral"}>{snapshot?.agent.mode === "live" ? "LIVE · REAL FUNDS" : "DRY-RUN · SIMULATED TRADES"}</Pill>
          <Pill tone={statusTone(snapshot?.agent.status ?? null)}>
            <Dot tone={statusTone(snapshot?.agent.status ?? null)} />
            {statusLabel(snapshot?.agent.status ?? null)}
          </Pill>
          <Pill tone={snapshot?.market.usEquitiesOpen ? "warn" : "good"}>{snapshot ? `${snapshot.market.usEquitiesOpen ? "US market open" : "US market closed"} · ${snapshot.market.nowEt}` : "…"}</Pill>
        </div>
      </header>

      {state.status === "loading" && <div className="notice">Loading the public ledger…</div>}
      {state.status === "empty" && (
        <div className="notice">
          The agent has not published a snapshot yet. Run <code>pnpm agent once</code> once; this page refreshes every 10 seconds.
        </div>
      )}
      {errorMessage !== null && <div className="notice notice--bad">Could not load the snapshot: {errorMessage}</div>}
      {overdue !== null && (
        <div className="notice notice--warn">
          The agent looks offline: its next cycle was due {ago(snapshot!.agent.nextCycleAt, now)}. Showing the last published state.
        </div>
      )}

      {snapshot && (
        <>
          <Kpis snapshot={snapshot} />
          <main className="grid">
            <Feed events={snapshot.events} now={now} freshIds={freshIds} filter={filter} onFilter={setFilter} />
            <div className="col">
              <Positions positions={snapshot.positions} />
              <Universe tickers={snapshot.tickers} />
              <RiskLimits limits={snapshot.limits} />
              <HowItWorks snapshot={snapshot} />
            </div>
          </main>
          <div className="updated">
            Last published {ago(snapshot.generatedAt, now)} · next open {clockEt(snapshot.market.nextOpenEt)} · refreshes every 10 s
          </div>
        </>
      )}

      <footer className="footer">
        <b>Experimental autonomous agent. Not investment advice. Small amounts. Results may be losses.</b>
        <span>P&L is shown as it is, including losses. In dry-run, trades are simulated at live on-chain quotes and marked as such.</span>
      </footer>
    </div>
  );
}

function statusTone(status: string | null): "good" | "warn" | "bad" | "neutral" {
  if (status === "running") return "good";
  if (status === "killed") return "bad";
  if (status === "stopped") return "warn";
  return "neutral";
}

function statusLabel(status: string | null): string {
  if (status === "running") return "AGENT RUNNING";
  if (status === "killed") return "KILL SWITCH ON";
  if (status === "stopped") return "AGENT STOPPED";
  return "CONNECTING";
}

