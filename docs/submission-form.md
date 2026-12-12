# Submission form — draft answers

Fill in everything in `[brackets]`. Keep the claims to what the dashboard proves.

**Project name**

AfterHours

**One-line description**

An autonomous agent on Base that pays for its own stock research with x402 and trades tokenized stocks 24/7, including while US markets are closed, publishing every payment, decision and trade.

**What it does**

Each cycle the agent reads tokenized-stock prices and NAV from the chain, manages open positions, and buys news and earnings through x402 (about $0.01–0.02 per request in USDC). Research and entries are available 24/7, subject to polling intervals, data availability and budget; the US equity session does not block trading. A reasoning step turns the evidence into one structured decision: ticker, direction, confidence, rationale. A deterministic risk gate in code decides whether anything is executed: per-trade and daily limits, exposure cap, slippage and price-impact guard, chase limit, kill switch. Approved decisions are swapped on Uniswap v3 with a hard minimum output. Positions are closed by stop loss, take profit or time; a pre-open exit is optional and disabled by default.

**Why x402**

Research is the agent's running cost, and x402 lets it pay per request, from its own wallet, with no account or API subscription: the fetch wrapper reads the HTTP 402 requirements, checks the price against a per-request ceiling and a rolling daily budget *before* signing, pays in USDC on Base, and retries. Every payment is logged with its transaction hash and shown on the dashboard.

**How Base is used**

Payments and trades settle on Base mainnet in USDC. Every approval and swap carries the ERC-8021 Builder Code suffix. Every x402 payment carries the same Builder Code through the x402 builder-code extension, so the facilitator stamps it on the settlement transaction. Tokenized stocks (NVDAc, AAPLc, METAc, GOOGLc) are the traded universe, priced against their Chainlink NAV feeds.

**Links**

- Repository: https://github.com/hosseingh07/afterhours
- Dashboard: https://afterhours-xi-ashy.vercel.app (mirror: https://hosseingh07.github.io/afterhours/)
- Demo video: [link]
- Agent wallet: 0x5C27e7784f4A28B9D482cB00f85D5d5bC2C9c79d
- Builder Code: bc_p08lehtc

**What is verified**

- Every pinned address and the swap calldata are checked against the chain by `pnpm agent verify-chain` (read-only).
- 71 automated tests cover the risk gate, decision validation, slippage, budget refusal before signing, the Builder Code on payments and swaps, P&L, the market calendar and publishing.
- Live payments and trades are on the dashboard feed with transaction hashes.

**What is not claimed**

No returns are claimed. The dashboard shows real P&L, losses included. The agent is experimental and trades small amounts.

**Built with**

TypeScript (Node.js), viem, @x402/fetch + @x402/evm, ox (ERC-8021), node:sqlite, React + Vite. Optional reasoning model: any OpenAI-compatible endpoint; without one, a transparent rules engine is used.

**Team**

[Name / handle]. Built for the Stocks Maxxing quest, Agentic Stock Finance track.

**What's next**

[Optional: own x402 data endpoint, a second strategy, a public leaderboard.]
