import type { ReactNode } from "react";
import { addressUrl, txUrl } from "../format.ts";

export function Pill({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`pill pill--${tone}`} title={title}>
      {children}
    </span>
  );
}

export type Tone = "neutral" | "good" | "bad" | "warn" | "info" | "violet" | "live";

export function Dot({ tone }: { tone: Tone }) {
  return <span className={`dot dot--${tone}`} aria-hidden="true" />;
}

export function TxLink({ hash, label = "Basescan" }: { hash: string | null; label?: string }) {
  if (!hash) return null;
  return (
    <a className="link" href={txUrl(hash)} target="_blank" rel="noreferrer noopener">
      {label} ↗
    </a>
  );
}

export function AddressLink({ address, shortened = true }: { address: string | null; shortened?: boolean }) {
  if (!address) return null;
  return (
    <a className="link link--mono" href={addressUrl(address)} target="_blank" rel="noreferrer noopener" title={address}>
      {shortened ? `${address.slice(0, 6)}…${address.slice(-4)}` : address}
    </a>
  );
}

export function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    decision: (
      <>
        <path d="M12 3a4.5 4.5 0 0 0-4.4 5.5A4 4 0 0 0 8 16h1" />
        <path d="M12 3a4.5 4.5 0 0 1 4.4 5.5A4 4 0 0 1 16 16h-1" />
        <path d="M12 3v18M9 21h6" />
      </>
    ),
    trade: (
      <>
        <path d="M4 8h13l-3.5-3.5" />
        <path d="M20 16H7l3.5 3.5" />
      </>
    ),
    payment: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5v9M9.5 9.8c0-1 1.1-1.6 2.5-1.6s2.5.6 2.5 1.6c0 2.6-5 1.5-5 4.2 0 1 1.1 1.7 2.5 1.7s2.5-.7 2.5-1.7" />
      </>
    ),
    block: (
      <>
        <path d="M12 3l8 3v6c0 4.6-3.2 8-8 9.5C7.2 20 4 16.6 4 12V6l8-3z" />
        <path d="M9 12l2 2 4-4.5" />
      </>
    ),
    error: (
      <>
        <path d="M12 4l9 16H3L12 4z" />
        <path d="M12 10v4.5M12 17.5v.2" />
      </>
    ),
    cycle: <path d="M3 12h4l2.5-6 4 12 2.5-6h5" />,
    system: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 11v5.5M12 7.6v.2" />
      </>
    ),
  };
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export type IconName = "decision" | "trade" | "payment" | "block" | "error" | "cycle" | "system";

/** Human label for an internal risk rule id. */
export function ruleLabel(rule: string): string {
  const known: Record<string, string> = {
    kill_switch: "Kill switch",
    us_market_open: "US market open",
    ticker_not_whitelisted: "Ticker not whitelisted",
    direction: "No long signal",
    min_confidence: "Confidence below minimum",
    min_trade_size: "Below minimum trade size",
    max_trade_size: "Above maximum trade size",
    max_daily_spend: "Rolling 24h spend limit",
    max_open_exposure: "Open exposure limit",
    one_position_per_ticker: "One position per ticker",
    max_positions: "Maximum positions",
    wallet_balance: "Wallet balance",
    daily_loss_limit: "Daily loss limit",
    nav_missing: "NAV missing",
    nav_stale: "NAV too old",
    no_market_price: "No market price",
    max_spread: "Pool spread too wide",
    reference_missing: "No reference price",
    no_chasing: "Already moved (no chasing)",
    execution: "Execution guard",
    exit_deferred: "Exit deferred",
  };
  return known[rule] ?? rule;
}

export function externalToken(address: string | null, label: string) {
  if (!address) return <>{label}</>;
  return (
    <a className="link" href={`https://basescan.org/token/${address}`} target="_blank" rel="noreferrer noopener">
      {label}
    </a>
  );
}
