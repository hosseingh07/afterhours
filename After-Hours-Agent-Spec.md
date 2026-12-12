# AfterHours — Build Spec (hand this whole file to the coding AI)

> Audience: an AI coding assistant. Read everything before writing code. Where this file says VERIFY, check the official docs first and do not guess addresses, APIs or parameters.

## 1. One-line pitch
AfterHours is an autonomous agent with a public wallet on Base. It **pays for its own research via x402 micropayments**, **trades Coinbase Tokenized Stocks (B20 tokens) 24/7, including while US markets are closed**, and **publishes every payment, decision and trade** on a live public dashboard and leaderboard. Every transaction carries a **Builder Code** (ERC-8021).

## 2. Why this project (context for decisions)
Target audience: the Base team (https://www.base.org/builders). Their stated focus areas include stablecoin payments, tokenized stocks / RWA, lending and yield, agent commerce with x402, and token launchpads. They run a "Stocks Maxxing Season" quest (build tokenized-stock products, build in public). Builder Grants Season 3 is "coming soon" (up to $5,000 per team). Builder Codes are the first step toward a grant.

So the project must show, in this order of importance:
1. **Transparency and storytelling** (public dashboard, reasoning logs, receipts) — this is the differentiator, not trading skill.
2. **Real x402 usage** (agent pays per API call) and, ideally, a small x402 API of our own.
3. **Real tokenized-stock activity** on Base, tagged with a Builder Code.

Success is a demo people can understand in one screenshot, not alpha.

## 3. Scope
### MVP (about 2 weeks)
- One agent, one strategy: react to earnings surprises and after-hours news for a small whitelist of tokenized stocks.
- 2–3 x402-paid data sources.
- Hard risk limits.
- Public Next.js dashboard with a live feed.
- Builder Code on all transactions.

### Stretch
- 2–3 agents with different strategies on a leaderboard.
- Our own x402-paywalled signal API listed in the x402 Bazaar.
- "Follow / copy" view (read-only, no custody).

### Out of scope
- Custody of user funds, accepting deposits, any investment advice, a token launch, US-person access.

## 4. Architecture
```
            +---------------------------+
            |  Scheduler / Event feed   |  (cron + news/earnings triggers)
            +-------------+-------------+
                          v
+-----------+     +---------------+     +------------------+
| x402 data |<----|  Agent loop   |---->| Execution layer  |
| sources   |pay  | (decide+log)  | tx  | wallet + DEX swap|
+-----------+     +-------+-------+     +---------+--------+
                          |                       |
                          v                       v
                 +----------------+       +---------------+
                 | Event log (DB) |<------| Chain indexer |
                 +--------+-------+       +---------------+
                          v
                 +----------------+
                 | Next.js public |
                 | dashboard      |
                 +----------------+
```

### Components
1. **Agent loop** (TypeScript/Node 20+). Each cycle: gather events -> (pay and) fetch data -> produce a structured decision -> pass the risk gate -> execute -> log.
2. **x402 client layer.** Wrap `fetch` so HTTP 402 responses are paid automatically in USDC on Base. VERIFY the current official client packages (TypeScript SDK in the x402 repo, `x402-fetch`/`x402-axios` style wrappers) at https://docs.cdp.coinbase.com/x402.
3. **Wallet.** Prefer CDP Server Wallets (Coinbase Developer Platform) for the agent key. Alternative: a plain viem account from a key in env vars. Keep only a small balance.
4. **Execution.** Swap USDC <-> tokenized stock on a Base DEX (Uniswap or Aerodrome) via their official SDK/router. Token and venue addresses: https://www.base.org/stocks — **VERIFY, never hardcode from memory**.
5. **Price/oracle check.** Chainlink data feeds exist for these tokens per Base's launch announcement. VERIFY feed addresses in the Chainlink docs. Use it as a sanity check against DEX price.
6. **Event log.** SQLite or Postgres. Table `events` with: id, ts, type (`payment` | `decision` | `trade` | `risk_block` | `error`), payload JSON, tx_hash nullable.
7. **Dashboard.** Next.js (app router) + a simple API route reading `events`. Live updates via SSE or polling. Each row links to Basescan.

## 5. Builder Codes (ERC-8021) — must have
- Register the project at https://www.base.dev and copy the Builder Code (Settings -> Builder Codes). Agents can also request one via API: `POST https://api.base.dev/v1/agents/builder-codes` with body `{ "walletAddress": "<agent wallet>" }`. VERIFY the current request/response format.
- Generate the suffix once:
```ts
import { Attribution } from "ox/erc8021";
export const DATA_SUFFIX = Attribution.toDataSuffix({ codes: ["YOUR-BUILDER-CODE"] });
```
- Wagmi: pass `dataSuffix` in `createConfig`, or the `dataSuffix` capability with `useSendCalls`. Viem: `createWalletClient({ ..., dataSuffix: DATA_SUFFIX })`. CDP smart accounts have their own Builder Code setup (see CDP wallet docs).
- Verify on base.dev (Onchain -> transaction counts) and with the Builder Code validation tool linked from the Base docs.
- Gas overhead is tiny (16 gas per non-zero byte).

## 6. Strategy v0 (keep it simple and explainable)
- Universe: 4–6 tokenized stocks with enough liquidity. Initially the first batch: NVDAc, AAPLc, METAc, GOOGLc. VERIFY which are live and their liquidity.
- Trigger: fresh earnings or news at any time, including while US equity markets are closed. Regular US trading, pre-market, weekends and holidays must not block research or entries on Base.
- Signal: an LLM call summarizes the event into `{ticker, direction, confidence 0-1, rationale}`; trade only if confidence >= threshold AND the DEX price has not already moved more than X% (avoid chasing).
- Exit: maximum holding time, take profit or stop-loss. Closing before the US market opens is optional and disabled by default.
- Every decision (including "no trade") is logged with its rationale and which paid sources were used. The reasoning log is a core feature.

## 7. Risk limits (enforced in code, not in the prompt)
- Max position per trade, max daily spend, max open exposure, max slippage (reject if quote worse than limit), max x402 spend per day, kill switch (env flag + dashboard-hidden admin route).
- Dry-run mode (no real txs) and testnet mode (Base Sepolia) before mainnet. Mainnet starts with a very small balance.
- The LLM never signs or sends anything directly. It only returns a structured decision which deterministic code validates against these limits.
- Never log private keys or API secrets. Use `.env`, `.gitignore` it, provide `.env.example`.

## 8. Compliance and honesty requirements
- Coinbase Tokenized Stocks are not available to US persons, and some DEX frontends geo-restrict. Show a clear banner on the dashboard.
- Banner text: "Experimental autonomous agent. Not investment advice. Small amounts. Results may be losses."
- The builder should check the eligibility terms of Base grants and Coinbase services for their own jurisdiction (sanctions/compliance rules may apply) before applying.
- Do not claim returns. Display the real P&L, including losses.

## 9. Suggested repo layout
```
afterhours/
  apps/web/            # Next.js dashboard
  packages/agent/      # agent loop, strategy, risk gate
  packages/x402/       # paid-fetch wrapper + optional x402 server (signal API)
  packages/chain/      # wallet, swap, builder-code suffix, price checks
  packages/db/         # schema + event log
  .env.example
  README.md
```

## 10. Environment variables (names only)
`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `AGENT_WALLET_ID` (or `AGENT_PRIVATE_KEY` for plain viem), `BASE_RPC_URL`, `BASE_SEPOLIA_RPC_URL`, `BUILDER_CODE`, `LLM_API_KEY`, `DATABASE_URL`, `MAX_TRADE_USD`, `MAX_DAILY_USD`, `MAX_SLIPPAGE_BPS`, `MAX_X402_DAILY_USD`, `DRY_RUN`, `NETWORK` (`sepolia`|`mainnet`).

## 11. Build order and acceptance criteria
| Step | Deliverable | Done when |
|---|---|---|
| 1 | Wallet on Base Sepolia, funded | Agent can send a tx |
| 2 | One x402 paid request | Response received, payment appears as an `events` row with tx hash |
| 3 | Builder Code suffix on txs | base.dev / validator shows attribution |
| 4 | Agent loop in dry-run | Decisions logged with rationale, risk gate blocks bad ones in tests |
| 5 | Swap on testnet or mainnet-small | Trade tx hash logged, slippage guard tested |
| 6 | Dashboard | Public page shows live feed, balances, P&L, Basescan links |
| 7 | Polish | README, demo video script, disclaimer banner, kill switch tested |
| 8 | Stretch | Second agent/strategy + leaderboard; own x402 API in the Bazaar |

Write unit tests for: risk gate, suffix generation, decision schema validation, slippage rejection.

## 12. Launch plan (not code, but do not skip)
1. Build in public on X from day 1 (short clips of the dashboard and the first x402 payment).
2. Join the Stocks Maxxing quest (announced via the @buildonbase X account).
3. Book Base office hours (Fridays) to get feedback before the final polish.
4. Tag the launch post for Baseposting coverage (not guaranteed).
5. Apply to Builder Grants Season 3 when it opens (up to $5,000 per team).

## 13. Reference links (VERIFY current versions)
- Base builders: https://www.base.org/builders
- Base docs index (LLM-friendly): https://docs.base.org/llms.txt
- Builder Codes: https://docs.base.org/base-chain/builder-codes
- Base dashboard: https://www.base.dev
- Tokenized stocks, venues and addresses: https://www.base.org/stocks
- x402 docs: https://docs.cdp.coinbase.com/x402
- x402 ecosystem: https://www.x402.org/ecosystem
- Base agent skills for coding assistants: `npx skills add base/skills --skill build-on-base`

## 14. Rules for the coding AI
- Do not invent contract addresses, API endpoints or package names. If unsure, say so and look it up in the docs above.
- Start in dry-run/testnet. Never put real keys in code or commits.
- Prefer small, working increments in the order of section 11. Ask the human before switching to mainnet.
- Keep dependencies minimal and pin versions.
