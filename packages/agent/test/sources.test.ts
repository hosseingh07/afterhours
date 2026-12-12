import assert from "node:assert/strict";
import test from "node:test";
import { normalizeEarnings, normalizeFdNews, normalizeMassiveNews, normalizeOpenClose, sources } from "../src/sources.ts";

test("Massive news keeps only articles about our ticker and normalises time and sentiment", () => {
  const items = normalizeMassiveNews(
    {
      results: [
        { id: "a1", title: "NVIDIA beats", description: "EPS above consensus", published_utc: "2026-12-12T02:50:00Z", article_url: "https://x/1", insights: [{ ticker: "NVDA", sentiment: "positive" }] },
        { id: "b1", title: "Apple unveils", description: "x", published_utc: "2026-12-12T02:40:00Z", insights: [{ ticker: "AAPL", sentiment: "positive" }] },
        { id: "a1", title: "duplicate", published_utc: "2026-12-12T02:55:00Z", insights: [{ ticker: "NVDA", sentiment: "neutral" }] },
        { id: "a2", title: "untagged market wrap", published_utc: "2026-12-12T02:30:00Z" },
        { id: "a3", description: "no title" },
      ],
    },
    "NVDA",
  );
  assert.deepEqual(
    items.map((i) => [i.id, i.title, i.sentiment]),
    [
      ["a1", "NVIDIA beats", "positive"],
      ["a2", "untagged market wrap", null],
    ],
  );
  assert.equal(items[0]!.publishedAt, "2026-12-12T02:50:00.000Z");
  assert.equal(items[0]!.source, "massive");
  assert.equal(items[1]!.url, null);
});

test("nanosecond timestamps are handled", () => {
  const [item] = normalizeMassiveNews({ results: [{ id: "n", title: "t", published_utc: 1765507800000000000, insights: [{ ticker: "NVDA" }] }] }, "NVDA");
  assert.equal(item!.publishedAt, new Date(1765507800000).toISOString());
});

test("Financial Datasets news is keyed by URL and filtered by ticker", () => {
  const items = normalizeFdNews(
    {
      news: [
        { ticker: "NVDA", title: "NVIDIA news", date: "2026-12-12T02:00:00+00:00", url: "https://x/n", source: "Wire" },
        { ticker: "AAPL", title: "Apple news", date: "2026-12-12T02:00:00+00:00", url: "https://x/a" },
        { ticker: "NVDA", title: "dup", date: "2026-12-12T02:10:00+00:00", url: "https://x/n" },
      ],
    },
    "NVDA",
  );
  assert.deepEqual(
    items.map((i) => i.title),
    ["NVIDIA news"],
  );
  assert.equal(items[0]!.id, "https://x/n");
});

test("earnings records are read defensively, whatever the provider calls the fields", () => {
  const [stated, computed, sparse] = normalizeEarnings(
    {
      earnings: [
        { ticker: "NVDA", fiscal_year: 2027, fiscal_quarter: 3, filing_date: "2026-11-19", eps: 2.11, eps_estimate: 2.02, surprise: 0.09, surprise_percentage: 4.46, revenue: 75e9 },
        { ticker: "NVDA", fiscal_period: "Q2", fiscal_year: 2027, date: "2026-08-26", actual_eps: 1.5, estimated_eps: 1.6 },
        { ticker: "NVDA", period: "Q1" },
        { ticker: "AAPL", eps: 9 },
      ],
    },
    "NVDA",
  );
  assert.equal(stated!.period, "3 2027");
  assert.equal(stated!.reportedAt, "2026-11-19T00:00:00.000Z");
  assert.ok(Math.abs(stated!.epsSurprisePct! - 4.46) < 1e-9);
  assert.equal(stated!.revenueUsd, 75e9);
  assert.equal(stated!.raw.filing_date, "2026-11-19");
  assert.ok(computed!.epsSurprisePct !== null && Math.abs(computed!.epsSurprisePct + 6.25) < 1e-9); // (1.5 − 1.6) / 1.6
  assert.equal(computed!.period, "Q2 2027");
  assert.equal(sparse!.epsSurprisePct, null);
  assert.equal(sparse!.reportedAt, null);
});

test("open/close reference prices", () => {
  const ref = normalizeOpenClose({ ticker: "NVDA", close: 125.9, afterHours: 126.1 }, "NVDA", "2026-12-11")!;
  assert.deepEqual(ref, { ticker: "NVDA", date: "2026-12-11", close: 125.9, afterHours: 126.1, preMarket: null });
  assert.equal(normalizeOpenClose({ status: "NOT_FOUND" }, "NVDA", "2026-12-11"), null);
});

test("sources.* pay through the getter and return the payment for the log", async () => {
  const calls: string[] = [];
  const get = async (url: string) => {
    calls.push(url);
    return {
      response: new Response(JSON.stringify(url.includes("massive") ? { results: [{ id: "1", title: "t", published_utc: "2026-12-12T00:00:00Z", insights: [{ ticker: "NVDA" }] }] } : { earnings: [{ ticker: "NVDA", eps: 1 }], news: [] }), { status: 200 }),
      payment: { url, serviceName: "Fake", network: "eip155:8453", amountUnits: 10_000n, amountUsdc: 0.01, txHash: "0xt", latencyMs: 2 },
    };
  };
  const news = await sources.massiveNews(get, "NVDA");
  assert.equal(news.items.length, 1);
  assert.equal(news.payment?.amountUsdc, 0.01);
  const earnings = await sources.fdEarnings(get, "NVDA");
  assert.equal(earnings.items.length, 1);
  assert.ok(calls[1]!.includes("/earnings?ticker=NVDA"));
});

test("a non-JSON or failing response is an error, not a silent empty list", async () => {
  const broken = async () => ({ response: new Response("<html>oops</html>", { status: 200 }), payment: null });
  await assert.rejects(sources.fdNews(broken, "NVDA"), /Non-JSON/);
  const failing = async () => ({ response: new Response("no", { status: 500 }), payment: null });
  await assert.rejects(sources.fdNews(failing, "NVDA"), /HTTP 500/);
});
