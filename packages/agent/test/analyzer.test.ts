import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { buildPrompt, createOpenAiAnalyzer, createRulesAnalyzer, extractJson, parseDecision, type AnalysisContext } from "../src/analyzer.ts";
import { marketClock } from "../src/time.ts";

const context: AnalysisContext = {
  ticker: "NVDAc",
  name: "NVIDIA",
  stock: "NVDA",
  now: new Date("2026-12-12T03:00:00Z"),
  clock: marketClock(new Date("2026-12-12T03:00:00Z")),
  market: { nav: 125.96, navAgeHours: 11, mark: 126.14, gapPct: 0.14, refPrice: 125.9, refKind: "after-hours stock price" },
  news: [
    {
      source: "massive",
      id: "1",
      ticker: "NVDAc",
      publishedAt: "2026-12-12T02:50:00Z",
      title: "NVIDIA beats estimates, raises guidance",
      summary: "Earnings per share came in well above consensus.",
      url: "https://example.com/a",
      sentiment: "positive",
    },
  ],
  earnings: null,
  position: null,
  limits: { maxChasePct: 1.5, minConfidence: 0.7, stopLossPct: 3, takeProfitPct: 4, maxHoldHours: 10 },
};

test("extractJson survives code fences and surrounding prose", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! Here it is: {"a":{"b":2}} Hope that helps.'), { a: { b: 2 } });
  assert.throws(() => extractJson("no json here"), /no JSON object/);
});

test("parseDecision accepts the documented shape", () => {
  const d = parseDecision({ ticker: "NVDAc", direction: "long", confidence: 0.82, rationale: "beat and raise" }, "NVDAc");
  assert.equal(d.direction, "long");
  assert.equal(d.confidence, 0.82);
  assert.equal(d.rationale, "beat and raise");
  assert.equal(d.expectedMovePct, null);
});

test("parseDecision normalises the wording models actually use", () => {
  for (const word of ["none", "flat", "neutral", "hold", "short", "sell"]) {
    assert.equal(parseDecision({ ticker: "NVDAc", direction: word, confidence: 0.9, rationale: "x" }, "NVDAc").direction, "none", word);
  }
  assert.equal(parseDecision({ ticker: "NVDAc", direction: "buy", confidence: 0.9, rationale: "x" }, "NVDAc").direction, "long");
  assert.equal(parseDecision({ ticker: "NVDAc", direction: "long", confidence: 8, rationale: "x" }, "NVDAc").confidence, 0.8); // 0–10 scale
  assert.equal(parseDecision({ ticker: "NVDAc", direction: "long", confidence: 85, rationale: "x" }, "NVDAc").confidence, 0.85); // 0–100 scale
  assert.equal(parseDecision({ ticker: "nvdac", direction: "long", confidence: 0.9, rationale: "x" }, "NVDAc").ticker, "NVDAc");
});

test("parseDecision rejects anything that is not a safe decision", () => {
  assert.throws(() => parseDecision({ ticker: "AAPLc", direction: "long", confidence: 0.9, rationale: "x" }, "NVDAc"), /not NVDAc/);
  assert.throws(() => parseDecision({ ticker: "NVDAc", direction: "yolo", confidence: 0.9, rationale: "x" }, "NVDAc"), /unknown direction/);
  assert.throws(() => parseDecision({ ticker: "NVDAc", direction: "long", confidence: "high", rationale: "x" }, "NVDAc"), /not a number/);
  assert.throws(() => parseDecision({ ticker: "NVDAc", direction: "long", confidence: 0.9, rationale: "" }, "NVDAc"));
  assert.throws(() => parseDecision({ ticker: "NVDAc", direction: "long", confidence: 150, rationale: "x" }, "NVDAc")); // 1.5 even on a 0–100 scale
  assert.throws(() => parseDecision({ ticker: "NVDAc", direction: "long", confidence: -0.5, rationale: "x" }, "NVDAc"));
  // A value just above 1 is read as a 0–10 score, which can only lower the confidence.
  assert.equal(parseDecision({ ticker: "NVDAc", direction: "long", confidence: 1.5, rationale: "x" }, "NVDAc").confidence, 0.15);
  assert.throws(() => parseDecision([1, 2], "NVDAc"), /not an object/);
  assert.throws(() => parseDecision(null, "NVDAc"), /not an object/);
});

test("the prompt asks for strict JSON and carries the evidence", () => {
  const now = new Date("2026-12-15T17:00:00Z");
  const { system, user } = buildPrompt({ ...context, now, clock: marketClock(now) });
  assert.match(system, /24 hours a day, seven days a week/);
  assert.match(system, /not a restriction on entering a trade/);
  assert.match(system, /Return only JSON/);
  const evidence = JSON.parse(user);
  assert.equal(evidence.ticker, "NVDAc");
  assert.equal(evidence.usMarket, "regular session open");
  assert.equal(evidence.recentNews[0].title, context.news[0]!.title);
});

test("the rules engine is conservative: no evidence means no trade", async () => {
  const rules = createRulesAnalyzer();
  const quiet = await rules.analyze({ ...context, news: [] });
  assert.equal(quiet.direction, "none");
  assert.equal(quiet.confidence, 0);
  assert.match(quiet.rationale, /No trade/);
});

test("the rules engine goes long only on clear positive evidence and explains why", async () => {
  const rules = createRulesAnalyzer();
  const positive = await rules.analyze(context);
  assert.equal(positive.direction, "long");
  assert.equal(positive.confidence, 0.5); // one positive article is not enough for the 0.7 confidence gate
  assert.ok(positive.keyDrivers!.some((d) => /positive sentiment/.test(d)));

  const strong = await rules.analyze({
    ...context,
    news: [
      ...context.news,
      { ...context.news[0]!, id: "2", title: "NVIDIA raises guidance on data-center demand", summary: "Outlook raised across segments.", sentiment: "positive" },
    ],
  });
  assert.equal(strong.direction, "long");
  assert.equal(strong.confidence, 0.95); // two positive articles with bullish wording, at the engine's cap
  assert.match(strong.rationale, /Evidence is net positive/);

  const negative = await rules.analyze({
    ...context,
    news: [{ ...context.news[0]!, title: "NVIDIA misses estimates, cuts guidance", sentiment: "negative" }],
  });
  assert.equal(negative.direction, "none");
});

test("the rules engine does not add to an open position or chase an extended token", async () => {
  const rules = createRulesAnalyzer();
  const held = await rules.analyze({ ...context, position: { qty: 0.01, avgPrice: 120, unrealizedPct: 5 } });
  assert.equal(held.direction, "none");
  const extended = await rules.analyze({ ...context, market: { ...context.market, gapPct: 1.2 } });
  assert.equal(extended.direction, "none");
});

test("the OpenAI-compatible client parses a reply and falls back when JSON mode is unsupported", async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      calls += 1;
      const request = JSON.parse(body) as { response_format?: unknown; model?: string; messages?: { role: string; content: string }[] };
      assert.equal(req.headers.authorization, "Bearer test-key");
      assert.equal(request.model, "test-model");
      if (request.response_format) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("response_format is not supported");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '```json\n{"ticker":"NVDAc","direction":"long","confidence":0.84,"rationale":"Beat and raise"}\n```' } }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const analyzer = createOpenAiAnalyzer({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test-key", model: "test-model" });
    const decision = await analyzer.analyze(context);
    assert.equal(decision.direction, "long");
    assert.equal(decision.confidence, 0.84);
    assert.equal(calls, 2);
  } finally {
    server.close();
  }
});

test("a model that keeps failing makes the analyzer throw, so the caller can fall back to rules", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(500);
    res.end("boom");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const analyzer = createOpenAiAnalyzer({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "k", model: "m", retryDelaysMs: [0, 0, 0] });
    await assert.rejects(analyzer.analyze(context), /HTTP 500/);
  } finally {
    server.close();
  }
});
