import fs from "node:fs";
import type { Getter } from "./sources.ts";

/**
 * Serves recorded provider responses instead of the real endpoints. Used in dry-run
 * so the whole pipeline (normalisers, analysis, risk gate, simulated fills) runs
 * without a wallet and without spending anything. Nothing here can make a payment.
 *
 * Timestamps are made "recent" relative to `now()`. Pass the agent's clock so that
 * a CLOCK_OVERRIDE run and the replay agree on what "recent" means.
 *
 * Fixture shape (see packages/agent/fixtures/replay-sample.json):
 * {
 *   "massiveNews": { "NVDA": { "results": [ ... ] } },
 *   "fdNews":      { "NVDA": { "news": [ ... ] } },
 *   "fdEarnings":  { "NVDA": { "earnings": [ ... ] } },
 *   "openClose":   { "NVDA": { "close": 189.4, "afterHours": 192.1 } }
 * }
 */
export function createReplayGetter(file: string, now: () => Date = () => new Date()): Getter {
  const fixture = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
  const section = (name: string): Record<string, unknown> => (fixture[name] ?? {}) as Record<string, unknown>;
  // New ids per process, so each run analyses the fixture again instead of skipping it as "already seen".
  const nonce = Date.now().toString(36);

  const shiftTimes = (rows: unknown, keys: string[], idKey: string | null): unknown => {
    if (!Array.isArray(rows)) return rows;
    let newest = 0;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      for (const key of keys) {
        const t = Date.parse(String((row as Record<string, unknown>)[key] ?? ""));
        if (Number.isFinite(t)) newest = Math.max(newest, t);
      }
    }
    const shift = newest ? now().getTime() - 5 * 60_000 - newest : 0;
    return rows.map((row) => {
      if (!row || typeof row !== "object") return row;
      const copy = { ...(row as Record<string, unknown>) };
      for (const key of keys) {
        const t = Date.parse(String(copy[key] ?? ""));
        if (Number.isFinite(t)) copy[key] = new Date(t + shift).toISOString();
      }
      if (idKey) copy.id = `${String(copy[idKey] ?? "item")}-${nonce}`;
      return copy;
    });
  };

  const lookup = (url: string): { data: unknown } | null => {
    let found: RegExpMatchArray | null;
    if ((found = url.match(/agent\.massive\.com\/v2\/reference\/news\?ticker=([A-Za-z.]+)/))) {
      const body = section("massiveNews")[found[1]!] as { results?: unknown } | undefined;
      return body ? { data: { ...body, results: shiftTimes(body.results, ["published_utc"], "id") } } : null;
    }
    if ((found = url.match(/api\.financialdatasets\.ai\/news\?ticker=([A-Za-z.]+)/))) {
      const body = section("fdNews")[found[1]!] as { news?: unknown } | undefined;
      return body ? { data: { ...body, news: shiftTimes(body.news, ["date", "published_at"], null) } } : null;
    }
    if ((found = url.match(/api\.financialdatasets\.ai\/earnings\?ticker=([A-Za-z.]+)/))) {
      const body = section("fdEarnings")[found[1]!] as { earnings?: unknown } | undefined;
      return body ? { data: { ...body, earnings: shiftTimes(body.earnings, ["filing_date", "date", "report_date"], null) } } : null;
    }
    if ((found = url.match(/agent\.massive\.com\/v1\/open-close\/([A-Za-z.]+)\/\d{4}-\d{2}-\d{2}/))) {
      const data = section("openClose")[found[1]!];
      return data ? { data } : null;
    }
    return null;
  };

  const KNOWN = ["agent.massive.com/v2/reference/news", "agent.massive.com/v1/open-close/", "api.financialdatasets.ai/news", "api.financialdatasets.ai/earnings"];
  return async (url: string) => {
    const hit = lookup(url);
    const isKnownEndpoint = KNOWN.some((part) => url.includes(part));
    // A known endpoint with nothing recorded for this ticker answers with an empty result, like the real service would on a quiet day.
    const data = hit ? hit.data : isKnownEndpoint ? { results: [], news: [], earnings: [] } : null;
    if (!data) {
      return { response: new Response(JSON.stringify({ error: "no replay data for this request" }), { status: 404 }), payment: null };
    }
    return { response: new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } }), payment: null };
  };
}
