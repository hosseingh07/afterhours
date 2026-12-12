import type { PaymentRecord } from "@afterhours/x402";

export type Sentiment = "positive" | "negative" | "neutral";

export interface NewsItem {
  source: "massive" | "financialdatasets";
  id: string;
  ticker: string;
  publishedAt: string;
  title: string;
  summary: string;
  url: string | null;
  sentiment: Sentiment | null;
}

export interface EarningsItem {
  source: "financialdatasets";
  id: string;
  ticker: string;
  period: string;
  reportedAt: string | null;
  eps: number | null;
  epsEstimate: number | null;
  epsSurprisePct: number | null;
  revenueUsd: number | null;
  revenueEstimateUsd: number | null;
  /** The provider's own record, handed to the reasoning model untouched. */
  raw: Record<string, unknown>;
}

export interface RefPrice {
  ticker: string;
  date: string;
  close: number | null;
  afterHours: number | null;
  preMarket: number | null;
}

export interface Fetched<T> {
  items: T[];
  payment: PaymentRecord | null;
}

/** Performs one HTTP request, paying with x402 when the resource asks for it. */
export type Getter = (url: string, init?: RequestInit) => Promise<{ response: Response; payment: PaymentRecord | null }>;

export const MASSIVE_NEWS_URL = (stock: string): string =>
  `https://agent.massive.com/v2/reference/news?ticker=${encodeURIComponent(stock)}&limit=10&order=desc&sort=published_utc`;
export const MASSIVE_OPEN_CLOSE_URL = (stock: string, date: string): string =>
  `https://agent.massive.com/v1/open-close/${encodeURIComponent(stock)}/${date}`;
export const FD_NEWS_URL = (stock: string): string =>
  `https://api.financialdatasets.ai/news?ticker=${encodeURIComponent(stock)}&limit=10`;
export const FD_EARNINGS_URL = (stock: string): string =>
  `https://api.financialdatasets.ai/earnings?ticker=${encodeURIComponent(stock)}&limit=2`;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function getJson(get: Getter, url: string): Promise<{ json: unknown; payment: PaymentRecord | null }> {
  const { response, payment } = await get(url);
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${hostOf(url)}`);
  try {
    return { json: JSON.parse(text) as unknown, payment };
  } catch {
    throw new Error(`Non-JSON response from ${hostOf(url)}`);
  }
}

type Obj = Record<string, unknown>;

function asRecords(value: unknown): Obj[] {
  return Array.isArray(value) ? value.filter((x): x is Obj => !!x && typeof x === "object" && !Array.isArray(x)) : [];
}

function toIso(value: unknown): string | null {
  if (typeof value === "number" && value > 0) {
    // Nanosecond timestamps (Polygon style) overflow Date, so trim to milliseconds.
    const ms = value > 1e14 ? Math.floor(value / 1e6) : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === "string" && value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Number(value.replace(/[$,%\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function sentimentOf(value: unknown): Sentiment | null {
  return value === "positive" || value === "negative" || value === "neutral" ? value : null;
}

export function normalizeMassiveNews(json: unknown, stock: string): NewsItem[] {
  const results = asRecords((json as { results?: unknown }).results);
  const out: NewsItem[] = [];
  const seen = new Set<string>();
  for (const x of results) {
    const insights = asRecords(x.insights);
    const mine = insights.find((i) => String(i.ticker ?? "").toUpperCase() === stock);
    // Massive tags each article with the tickers it discusses; keep only ours when tags exist.
    if (insights.length > 0 && !mine) continue;
    const title = String(x.title ?? "").trim();
    const publishedAt = toIso(x.published_utc);
    if (!title || !publishedAt) continue;
    const id = String(x.id ?? `${title}|${publishedAt}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      source: "massive",
      id,
      ticker: stock,
      publishedAt,
      title,
      summary: String(x.description ?? "").slice(0, 800),
      url: typeof x.article_url === "string" ? x.article_url : null,
      sentiment: sentimentOf(mine?.sentiment),
    });
  }
  return out;
}

export function normalizeFdNews(json: unknown, stock: string): NewsItem[] {
  const rows = asRecords((json as { news?: unknown }).news);
  const out: NewsItem[] = [];
  const seen = new Set<string>();
  for (const x of rows) {
    if (x.ticker && String(x.ticker).toUpperCase() !== stock) continue;
    const title = String(x.title ?? "").trim();
    const publishedAt = toIso(x.date ?? x.published_at);
    if (!title || !publishedAt) continue;
    const url = typeof x.url === "string" ? x.url : null;
    const id = typeof x.id === "string" ? x.id : (url ?? `${title}|${publishedAt}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      source: "financialdatasets",
      id,
      ticker: stock,
      publishedAt,
      title,
      summary: String(x.summary ?? x.description ?? "").slice(0, 800),
      url,
      sentiment: sentimentOf((x.sentiment as Obj | undefined)?.summary_sentiment ?? (x.sentiment as Obj | undefined)?.title_sentiment),
    });
  }
  return out;
}

function firstNumber(x: Obj, keys: string[]): number | null {
  for (const key of keys) {
    const n = toNumber(x[key]);
    if (n !== null) return n;
  }
  return null;
}

export function normalizeEarnings(json: unknown, stock: string): EarningsItem[] {
  const rows = asRecords((json as { earnings?: unknown }).earnings);
  return rows.flatMap((x): EarningsItem[] => {
    if (x.ticker && String(x.ticker).toUpperCase() !== stock) return [];
    const period = String(x.fiscal_period ?? x.fiscal_quarter ?? "").trim();
    const year = x.fiscal_year !== undefined ? String(x.fiscal_year) : "";
    const reportedAt = toIso(x.filing_date ?? x.date ?? x.report_date);
    const eps = firstNumber(x, ["eps", "actual_eps", "reported_eps"]);
    const epsEstimate = firstNumber(x, ["eps_estimate", "estimated_eps", "eps_consensus", "consensus_eps"]);
    const statedSurprise = firstNumber(x, ["surprise_percentage", "eps_surprise_pct", "surprise_pct"]);
    const surpriseAbs = firstNumber(x, ["surprise"]);
    let epsSurprisePct = statedSurprise;
    // "surprise" is ambiguous across providers: an absolute EPS delta or already a percentage.
    if (epsSurprisePct === null && surpriseAbs !== null) {
      epsSurprisePct = eps !== null && epsEstimate !== null && epsEstimate !== 0 && Math.abs(surpriseAbs) >= 0.005
        ? (surpriseAbs / Math.abs(epsEstimate)) * 100
        : surpriseAbs;
    }
    if (epsSurprisePct === null && eps !== null && epsEstimate) {
      epsSurprisePct = ((eps - epsEstimate) / Math.abs(epsEstimate)) * 100;
    }
    const revenue = firstNumber(x, ["revenue"]);
    const revenueEstimate = firstNumber(x, ["revenue_estimate", "estimated_revenue", "revenue_consensus"]);
    const id = `${stock}:${year}:${period}:${reportedAt ?? "?"}`;
    return [{
      source: "financialdatasets",
      id,
      ticker: stock,
      period: year && period ? `${period} ${year}`.trim() : period || "latest",
      reportedAt,
      eps,
      epsEstimate,
      epsSurprisePct,
      revenueUsd: revenue,
      revenueEstimateUsd: revenueEstimate,
      raw: x,
    }];
  });
}

export function normalizeOpenClose(json: unknown, stock: string, date: string): RefPrice | null {
  const x = (json ?? {}) as Obj;
  const close = toNumber(x.close);
  const afterHours = toNumber(x.afterHours);
  const preMarket = toNumber(x.preMarket);
  if (close === null && afterHours === null && preMarket === null) return null;
  return { ticker: stock, date, close, afterHours, preMarket };
}

export const sources = {
  massiveNews: async (get: Getter, stock: string): Promise<Fetched<NewsItem>> => {
    const { json, payment } = await getJson(get, MASSIVE_NEWS_URL(stock));
    return { items: normalizeMassiveNews(json, stock), payment };
  },
  fdNews: async (get: Getter, stock: string): Promise<Fetched<NewsItem>> => {
    const { json, payment } = await getJson(get, FD_NEWS_URL(stock));
    return { items: normalizeFdNews(json, stock), payment };
  },
  fdEarnings: async (get: Getter, stock: string): Promise<Fetched<EarningsItem>> => {
    const { json, payment } = await getJson(get, FD_EARNINGS_URL(stock));
    return { items: normalizeEarnings(json, stock), payment };
  },
  openClose: async (get: Getter, stock: string, date: string): Promise<Fetched<RefPrice>> => {
    const { json, payment } = await getJson(get, MASSIVE_OPEN_CLOSE_URL(stock, date));
    return { items: [normalizeOpenClose(json, stock, date)].filter((x): x is RefPrice => x !== null), payment };
  },
};
