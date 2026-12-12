# AfterHours

An autonomous agent with a public wallet on **Base**. It pays for its own research with **x402** micropayments in USDC, trades Coinbase **tokenized stocks** 24/7, including while US equity markets are closed, and publishes every payment, decision, block and trade on a public dashboard.

The reasoning model never signs or sends anything. It only returns one structured decision; deterministic risk code decides whether anything happens.

> Experimental autonomous agent. Not investment advice. Small amounts. Results may be losses.
> Coinbase Tokenized Stocks are not available to US persons, and some DEX frontends geo-restrict.

**Live:** dashboard <https://afterhours-xi-ashy.vercel.app> (mirror: <https://hosseingh07.github.io/afterhours/>) · agent wallet [`0x5C27e7784f4A28B9D482cB00f85D5d5bC2C9c79d`](https://basescan.org/address/0x5C27e7784f4A28B9D482cB00f85D5d5bC2C9c79d) on Base

## How one cycle works

```
prices + balances ──▶ exit management ──▶ research (paid, available 24/7)
                                              │  news $0.01 · earnings $0.02 · reference price $0.01
                                              ▼
                                   decision  { ticker, direction, confidence, rationale }
                                              │   model (optional) or transparent rules engine
                                              ▼
                                   risk gate  (pure function, enforced in code)
                                              │
                              ┌───────────────┴───────────────┐
                          blocked                        swap on Uniswap v3
                          logged                          quote → slippage guard → hard minimum
```

- **Research and entries** are available 24/7, during regular US trading, pre-market, evenings, weekends and holidays. The US market clock provides context, not an entry restriction. News is polled every 20 minutes, earnings hourly on weekdays, and completed-session reference prices when stale or on the configured after-hours interval. Trades still require fresh evidence, research budget and all risk checks to pass.
- **Decision.** Every decision is logged, including "no trade", with the evidence, the paid sources behind it and the engine that produced it.
- **Risk gate.** Kill switch, whitelist, confidence, size, daily spend, exposure, one position per ticker, wallet balance, daily loss, NAV sanity, spread, chase limit.
- **Exits.** Stop loss, take profit and maximum holding time apply in every session. Closing before the next US regular open is optional and disabled by default; set `CLOSE_BEFORE_OPEN_MINUTES` above zero to enable it. Existing environment overrides remain in effect. Exits can be deferred when execution guards reject a quote.
- **Kill switch.** `pnpm agent kill` stops every payment and transaction on the next cycle.

## Repository

```
packages/chain    addresses, clients, market reads, swaps, Builder Code suffix, on-chain verification
packages/x402     fetch wrapper that pays HTTP 402 in USDC on Base, budget enforced before signing
packages/db       event log (SQLite via node:sqlite), state derivation, dashboard snapshot contract
packages/agent    config, market clock, sources, analyzers, risk gate, executor, cycle, loop, publishing
apps/web          static dashboard (Vite + React) that reads data/snapshot.json
docs/             demo video script, submission form answers
```

## Requirements

- Node.js 24 (TypeScript is run natively; `node:sqlite` is built in). Tested on v24.4.0.
- pnpm 9.

## Setup

```bash
pnpm install
cp .env.example .env        # then edit it, see below
pnpm typecheck
pnpm test
pnpm agent verify-chain     # read-only: checks every pinned address and the swap calldata against Base
pnpm agent terms            # read-only: shows what each paid data source costs
```

### Settings (`.env`)

`DRY_RUN` defaults to **true**: nothing is signed, sent or paid until `DRY_RUN=false` is set explicitly *and* a wallet key is present.

| Variable | Meaning | Default |
|---|---|---|
| `AGENT_PRIVATE_KEY` | Wallet key (plain EOA on Base). Keep only a small balance in it. | none |
| `BUILDER_CODE` | The project's Builder Code from https://www.base.dev (register there, copy the code). Required to go live. The agent uses only this code and never requests another one: it is appended to every approval and swap, and sent with every x402 payment. | none |
| `DRY_RUN` | `false` to go live. Without a key the agent stays in dry-run whatever this says. | `true` |
| `KILL_SWITCH` | `true` stops every payment and transaction. | `false` |
| `REPLAY_FILE` | Dry-run only: sample data instead of paid endpoints. | sample fixture |
| `LLM_PROVIDER` | `auto`, `openai` (any OpenAI-compatible API), `x402` (paid per call) or `rules` | `auto` |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | Any OpenAI-compatible endpoint. Default: Z.ai, `glm-4.5-flash` (free tier; answers in 20–55 s per decision). `glm-4.7-flash` is listed as free too but answered error 1305 to every call when tested on 2026-12-12. Paid models (for example `glm-5.4`) need balance. If the model fails, the cycle falls back to the rules engine. | |
| `PUBLISH_MODE` | `git` pushes the dashboard data to the Pages branch after every cycle. | `none` |
| `PUBLISH_BRANCH` | Branch GitHub Pages serves. | `gh-pages` |

### Risk limits (all enforced in code)

| Limit | Default |
|---|---|
| `MAX_TRADE_USD` / `MIN_TRADE_USD` | 3 / 1 |
| `MAX_DAILY_USD` (traded per rolling 24 h) | 10 |
| `MAX_OPEN_EXPOSURE_USD` / `MAX_POSITIONS` | 6 / 2 |
| `MAX_SLIPPAGE_BPS` / `MAX_PRICE_IMPACT_PCT` / `MAX_SPREAD_BPS` | 100 / 0.75 / 150 |
| `MAX_CHASE_PCT` (token already above its reference price) | 1.5 |
| `MIN_CONFIDENCE` | 0.7 |
| `STOP_LOSS_PCT` / `TAKE_PROFIT_PCT` / `MAX_HOLD_HOURS` | 3 / 4 / 10 |
| `CLOSE_BEFORE_OPEN_MINUTES` (optional pre-open exit; 0 disables) | 0 |
| `DAILY_LOSS_LIMIT_USD` | 5 |
| `MAX_X402_DAILY_USD` / `MAX_X402_PER_REQUEST_USD` | 3 / 0.05 |

The research budget is the worst case per rolling 24 hours. When it is reached, research pauses (prices, exits and the heartbeat continue) until the window frees up.

## Running

```bash
pnpm agent wallet          # address, Builder Code, USDC and ETH balances, mode
pnpm agent once            # one cycle
pnpm agent once --force    # one cycle, fetch every source now (for demos)
pnpm agent loop            # forever, one cycle every POLL_SECONDS (default 600)
pnpm agent stop            # end a loop running in another terminal or in the background
pnpm agent status          # positions, P&L, spend, counters
pnpm agent kill            # stop switch on  (pnpm agent resume to continue)
pnpm dev                   # dashboard at http://localhost:5173
```

Live mode, in order:

1. Put `AGENT_PRIVATE_KEY` in `.env` (never in chat, code or commits), set `DRY_RUN=false`, remove `REPLAY_FILE`, and put the project's `BUILDER_CODE` in `.env` as well (the agent refuses to go live without it).
2. `pnpm agent wallet` shows the address. Fund it on Base with a small amount of USDC (trades + research) and a little ETH (gas).
3. `pnpm agent verify-chain` must print *All on-chain checks passed*.
4. `pnpm agent once` for the first live cycle. Check the dashboard feed.
5. `pnpm agent loop` and leave it running. The dashboard only updates while the agent runs.

## Dashboard deployment (GitHub Pages)

The dashboard is a static site. The agent (running on your machine) writes `snapshot.json` and pushes it to the Pages branch after each cycle. GitHub Pages rebuilds on every push and allows about 10 builds per hour, so keep `POLL_SECONDS` at 360 or more (the default 600 is fine).

**From your own GitHub account**

```bash
git init -b main
git add -A
git commit -m "AfterHours agent"
git remote add origin https://github.com/<you>/afterhours-agent.git
git push -u origin main
pnpm build
pnpm publish:site          # pushes the built site + data to the gh-pages branch
```

Then in the repository: Settings → Pages → *Deploy from a branch* → `gh-pages` / `(root)`.
The site is live at `https://<you>.github.io/afterhours-agent/` after a minute.
Set `PUBLISH_MODE=git` in `.env` so the loop keeps the data fresh on its own.

**From another account** (a team mate, an organisation, or a second account of yours)

1. That account creates an **empty public** repository. Public is required: GitHub Pages on private repositories needs a paid plan.
2. That account adds your GitHub username under Settings → Collaborators. You then push with your own login.
3. Run the same commands as above with that account's URL. If you need to push *as* that account instead, sign in with it (`gh auth login`, then `gh auth switch`) or use a token from that account when Git asks for credentials.
4. Enable Pages in that repository as described above.

Commits are attributed to the `user.name` / `user.email` Git is configured with. To commit under the other identity inside this repository only:

```bash
git config user.name "<name>"
git config user.email "<github noreply email>"
```

`.env`, `data/` and `node_modules/` are git-ignored. `git status` before the first push should not list `.env`.

**Vercel (the live host)**

Import the repository and deploy with the detected Vite settings. Vercel builds the dashboard from `main` and rebuilds only when `main` changes. The agent's data pushes do not trigger deployments: `vercel.json` proxies `/data/*` to the raw snapshot on the `gh-pages` branch, so every poll on the site reads the file the agent pushed last. Run `pnpm publish:site` once from your machine first and keep `PUBLISH_MODE=git` on.

## What is verified, and how

| Piece | Evidence |
|---|---|
| Token, NAV feed, factory, router and pool addresses | `pnpm agent verify-chain` reads them on Base (22 checks) |
| Swap calldata | Simulated against the real SwapRouter02 for every token, both directions; the router decodes it, finds the pool, runs the swap math and stops only at the token transfer |
| Function selectors | Pinned in tests against the router's deployed bytecode and the 4byte database |
| Builder Code suffix | Test decodes a signed transaction offline and checks the suffix follows the calldata |
| Builder Code on payments | Test captures the payment payload sent to a paid endpoint, checks it carries the code, and feeds it to the facilitator-side builder-code extension of the official SDK: the resulting suffix decodes to the code |
| x402 payment | Tests against a local x402 v2 server with the official SDK: sign, retry, settle, budget refusal before signing, refusal of other networks/assets/schemes |
| Paid endpoints | `pnpm agent terms` shows live 402 prices: Massive $0.01, Financial Datasets $0.02 |
| Risk gate, P&L, market clock, calendar, budget windows | 71 unit tests |
| Publishing | Test against a local bare remote |

A real payment and a real swap can only be proven with funds. After the first live cycle they are on the dashboard feed with transaction hashes.

## Choices that differ from a typical setup

- **Vite + React** instead of Next.js: the dashboard is plain static files, which is what GitHub Pages serves. There is no server, so the kill switch is the CLI, an environment flag or a file (`data/KILL`), not an admin route.
- **Mainnet only.** Tokenized stocks and the paid data sources exist on Base mainnet. Dry-run covers the no-funds case.
- **Plain wallet** (viem) rather than a hosted wallet: fewer moving parts and the key never leaves the machine.
- **The Builder Code comes from `.env` only.** The agent never asks Base for a code on its own. Approvals and swaps carry it as an ERC-8021 calldata suffix. An x402 payment is signed and sent by the facilitator, so there the agent sends the code in the payment payload (x402 builder-code extension) and the facilitator stamps it on the settlement transaction next to its own code.
- **The router has no deadline parameter.** A delayed swap can only fill inside the slippage band and can never spend more than the exact input.

## Tests

```bash
pnpm test        # node:test, no network required
pnpm typecheck
```

## Links

- Base builders: https://www.base.org/builders
- Builder Codes: https://docs.base.org/base-chain/builder-codes
- x402: https://docs.x402.org
- Tokenized stocks: https://www.base.org/stocks
