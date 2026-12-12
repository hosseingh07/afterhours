import { z } from "zod";
import type { EarningsItem, NewsItem } from "./sources.ts";
import type { Getter } from "./sources.ts";
import type { MarketClock } from "./time.ts";

/**
 * The only shape the reasoning model is allowed to produce. Everything else the
 * model says is dropped; this object is what the risk gate and executor consume.
 */
export const DecisionSchema = z.object({
  ticker: z.string(),
  direction: z.enum(["long", "none"]),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1).max(1200),
  expectedMovePct: z.number().min(-99).max(500).nullish(),
  keyDrivers: z.array(z.string().max(200)).max(6).nullish(),
});

export type Decision = z.infer<typeof DecisionSchema>;

export interface AnalysisMarket {
  nav: number | null;
  navAgeHours: number | null;
  mark: number | null;
  /** (mark − reference) / reference in percent. */
  gapPct: number | null;
  refPrice: number | null;
  refKind: string | null;
}

export interface AnalysisContext {
  ticker: string;
  name: string;
  stock: string;
  now: Date;
  clock: MarketClock;
  market: AnalysisMarket;
  news: NewsItem[];
  earnings: EarningsItem[] | null;
  position: { qty: number; avgPrice: number; unrealizedPct: number | null } | null;
  limits: { maxChasePct: number; minConfidence: number; stopLossPct: number; takeProfitPct: number; maxHoldHours: number };
}

export interface Analyzer {
  /** Human-readable engine name shown on the dashboard, e.g. "glm-4.5-flash (free tier)". */
  name: string;
  analyze(context: AnalysisContext): Promise<Decision>;
}

const NONE_DIRECTIONS = new Set(["none", "flat", "neutral", "hold", "no-trade", "no_trade", "skip", "wait", "short", "sell"]);

/** Pulls the first balanced JSON object out of a model reply that may carry prose or code fences. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("reply contains no JSON object");
  return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
}

/**
 * Accepts the loose wording models actually use ("flat", "short", 0–10 confidence
 * scales) and returns a strictly valid Decision, or throws with the reason.
 */
export function parseDecision(raw: unknown, expectedTicker: string): Decision {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("decision is not an object");
  const x = raw as Record<string, unknown>;
  const ticker = typeof x.ticker === "string" ? x.ticker.trim().toUpperCase() : expectedTicker;
  if (ticker !== expectedTicker.toUpperCase()) throw new Error(`decision is for ${ticker}, not ${expectedTicker}`);
  const rawDirection = String(x.direction ?? x.signal ?? x.action ?? "none").trim().toLowerCase();
  if (!["long", "buy"].includes(rawDirection) && !NONE_DIRECTIONS.has(rawDirection)) {
    throw new Error(`unknown direction "${rawDirection}"`);
  }
  const direction = ["long", "buy"].includes(rawDirection) ? "long" : "none";
  let confidence = typeof x.confidence === "number" ? x.confidence : Number(x.confidence);
  if (!Number.isFinite(confidence)) throw new Error("confidence is not a number");
  if (confidence > 1) confidence = confidence / (confidence <= 10 ? 10 : 100); // models sometimes score 0–10 or 0–100
  const rationale = String(x.rationale ?? x.reasoning ?? "").trim();
  const rawDrivers: unknown = x.keyDrivers ?? x.key_drivers ?? x.drivers;
  const drivers = Array.isArray(rawDrivers) ? rawDrivers.map((d) => String(d)).slice(0, 6) : null;
  return DecisionSchema.parse({
    ticker: expectedTicker,
    direction,
    confidence,
    rationale,
    expectedMovePct: typeof x.expectedMovePct === "number" || typeof x.expected_move_pct === "number" ? (x.expectedMovePct ?? x.expected_move_pct) : null,
    keyDrivers: drivers,
  });
}

export function buildPrompt(context: AnalysisContext): { system: string; user: string } {
  const system = [
    "You are the decision engine of AfterHours, an experimental autonomous agent that trades Coinbase tokenized stocks (tokens that mirror a stock 1:1) on the Base blockchain 24 hours a day, seven days a week, including when US equity markets are closed. The US equity session is context, not a restriction on entering a trade.",
    "You never place orders and you never touch money. You read evidence and return exactly one JSON object. Deterministic risk code decides afterwards whether anything is executed.",
    "Be conservative: most inputs must lead to direction \"none\". Call \"long\" only when there is a specific, material, ticker-specific catalyst (earnings beat or miss, guidance change, major contract, regulatory decision, surprise macro event with a clear read-through) that is likely to move the stock or token AND has not already been priced into the token.",
    "Ignore generic market chatter, old or repeated stories, analyst price-target tweaks without new information, and anything that is not about this company.",
    "If the token already trades well above its reference price, the move has happened: do not chase.",
    `Return only JSON: {"ticker": "${context.ticker}", "direction": "long" | "none", "confidence": number between 0 and 1, "rationale": "at most 60 words", "expectedMovePct": number or null, "keyDrivers": ["short strings"]}.`,
  ].join("\n");
  const user = JSON.stringify(
    {
      ticker: context.ticker,
      company: context.name,
      nowUtc: context.now.toISOString(),
      newYorkTime: context.clock.nowEt,
      usMarket: context.clock.regularOpen ? "regular session open" : "closed",
      market: {
        navUsd: context.market.nav,
        navAgeHours: context.market.navAgeHours === null ? null : Math.round(context.market.navAgeHours * 10) / 10,
        tokenPriceUsd: context.market.mark,
        tokenVsReferencePct: context.market.gapPct,
        reference: context.market.refKind,
        referencePriceUsd: context.market.refPrice,
      },
      currentPosition: context.position,
      latestEarnings: (context.earnings ?? []).map((e) => e.raw),
      recentNews: context.news.map((n) => ({
        publishedAt: n.publishedAt,
        title: n.title,
        summary: n.summary,
        sentiment: n.sentiment,
        source: n.source,
      })),
    },
    null,
    1,
  );
  return { system, user };
}

async function chatOnce(url: string, headers: Record<string, string>, model: string, messages: { role: string; content: string }[], jsonMode: boolean): Promise<string> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ model, messages, temperature: 0.2, ...(jsonMode ? { response_format: { type: "json_object" } } : {}) }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const status = res.status;
    const detail = (await res.text()).slice(0, 200);
    throw Object.assign(new Error(`HTTP ${status} from model API: ${detail}`), { status });
  }
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
  const content = data.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

/** Free tiers answer 429 under load; the last wait is long enough for the overload to pass. */
const RETRY_DELAYS_MS = [1500, 4000, 15_000];

/** Any OpenAI-compatible chat endpoint (Z.ai, OpenRouter, local models...). */
export function createOpenAiAnalyzer(options: { baseUrl: string; apiKey: string; model: string; name?: string; retryDelaysMs?: number[] }): Analyzer {
  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const retryDelays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  return {
    name: options.name ?? options.model,
    async analyze(context) {
      const { system, user } = buildPrompt(context);
      const messages = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      let lastError: unknown = null;
      let jsonMode = true;
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
          const text = await chatOnce(url, { authorization: `Bearer ${options.apiKey}` }, options.model, messages, jsonMode);
          return parseDecision(extractJson(text), context.ticker);
        } catch (error) {
          lastError = error;
          const status = (error as { status?: number }).status;
          if (status === 400 && jsonMode) jsonMode = false; // endpoint without JSON mode: retry plain
          if (attempt < retryDelays.length) await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    },
  };
}

/** Same wire format, but the request itself is paid per call with x402. */
export function createX402Analyzer(options: { url: string; model: string | null; get: Getter }): Analyzer {
  return {
    name: options.model ? `${options.model} via x402` : "x402 model endpoint",
    async analyze(context) {
      const { system, user } = buildPrompt(context);
      const { response } = await options.get(options.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(options.model ? { model: options.model } : {}),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          temperature: 0.2,
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} from x402 model endpoint`);
      const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      return parseDecision(extractJson(typeof content === "string" ? content : JSON.stringify(content ?? "")), context.ticker);
    },
  };
}

const POSITIVE_WORDS = [
  "beats", "beat estimates", "record revenue", "record profit", "raises guidance", "raised guidance", "upgrades", "upgrade to buy", "outperform",
  "strong forecast", "tops estimates", "surpasses", "wins approval", "fda approval", "approved", "buyback", "dividend increase",
  "biggest gain", "jumps", "soars", "surges", "rallies", "bullish", "raised price target", "new contract", "unveils", "strong demand",
];
const NEGATIVE_WORDS = [
  "misses", "miss", "cuts guidance", "downgrade", "probe", "investigation", "lawsuit", "sues", "recall", "ban", "fine", "penalty",
  "weak forecast", "warns", "warning", "falls", "drops", "plunges", "slumps", "tumbles", "bearish", "layoffs", "fraud", "halt", "short seller",
  "below estimates", "disappointing", "delay", "outage", "data breach",
];

/** Keyword and sentiment scorer used when no model is configured (or the model fails). Transparent by design: every driver is listed. */
export function createRulesAnalyzer(): Analyzer {
  return {
    name: "rules (no model)",
    async analyze(context) {
      const drivers: string[] = [];
      let score = 0;

      for (const item of context.news) {
        const text = `${item.title}. ${item.summary}`.toLowerCase();
        if (item.sentiment === "positive") {
          score += 0.3;
          drivers.push(`positive sentiment: ${item.title.slice(0, 90)}`);
        } else if (item.sentiment === "negative") {
          score -= 0.35;
          drivers.push(`negative sentiment: ${item.title.slice(0, 90)}`);
        }
        const pos = POSITIVE_WORDS.filter((w) => text.includes(w));
        const neg = NEGATIVE_WORDS.filter((w) => text.includes(w));
        if (pos.length && !neg.length) {
          score += 0.2;
          drivers.push(`bullish wording (${pos.slice(0, 2).join(", ")}): ${item.title.slice(0, 70)}`);
        } else if (neg.length && !pos.length) {
          score -= 0.25;
          drivers.push(`bearish wording (${neg.slice(0, 2).join(", ")}): ${item.title.slice(0, 70)}`);
        }
      }

      for (const e of context.earnings ?? []) {
        if (e.epsSurprisePct === null || !e.reportedAt) continue;
        const ageHours = (context.now.getTime() - Date.parse(e.reportedAt)) / 3_600_000;
        if (ageHours > 24) continue;
        if (e.epsSurprisePct >= 1.5) {
          score += Math.min(1, 0.4 + e.epsSurprisePct / 10);
          drivers.push(`EPS beat by ${e.epsSurprisePct.toFixed(1)}% (${e.period}, reported ${ageHours.toFixed(0)}h ago)`);
        } else if (e.epsSurprisePct <= -1.5) {
          score -= Math.min(1, 0.4 + Math.abs(e.epsSurprisePct) / 10);
          drivers.push(`EPS miss of ${Math.abs(e.epsSurprisePct).toFixed(1)}% (${e.period}, reported ${ageHours.toFixed(0)}h ago)`);
        }
      }

      if (context.market.gapPct !== null && context.market.gapPct > context.limits.maxChasePct / 2) {
        score -= 0.5;
        drivers.push(`token already ${context.market.gapPct.toFixed(2)}% above its reference price`);
      }
      if (context.position) {
        score -= 0.4;
        drivers.push("a position is already open for this ticker");
      }

      score = Math.max(-2, Math.min(2, score));
      const confidence = Math.min(0.95, Math.abs(score));
      const direction = score >= Math.max(0.35, context.limits.minConfidence * 0.6) ? "long" : "none";
      if (drivers.length === 0) drivers.push("no earnings surprise, no clear sentiment and no bullish or bearish keywords");
      return {
        ticker: context.ticker,
        direction,
        confidence,
        rationale:
          (direction === "long" ? "Evidence is net positive: " : "No trade: evidence does not justify a position. ") +
          drivers.slice(0, 4).join("; "),
        expectedMovePct: null,
        keyDrivers: drivers.slice(0, 6),
      };
    },
  };
}
