# Demo video script (about 100 seconds)

Record at 1080p with the browser on the left and a terminal on the right. Keep captions on.
Never show `.env` or a private key.

## Before recording

```bash
pnpm build && pnpm publish:site      # once, so the public dashboard exists
DRY_RUN=false pnpm agent loop        # leave it running; the feed fills up on its own
pnpm agent status                    # confirms: LIVE, wallet, Builder Code
```

Have three tabs ready: the dashboard, the wallet on Basescan, one payment transaction on Basescan.
Wait until the feed shows at least one `payment` and one `decision` card.

## Shots

| # | Seconds | Show | Say |
|---|---|---|---|
| 1 | 8 | Dashboard, top of page | "This is AfterHours, an autonomous agent with a public wallet on Base. It works while US markets are closed." |
| 2 | 15 | `Live feed`: a **payment** card. Click its transaction hash. | "It pays for its own research with x402, in USDC, a cent or two per request. Every payment is on-chain: here is the transaction." |
| 3 | 20 | Back to the feed: a **decision** card, click *Evidence & checks*. | "Every decision is logged, including the ones that do nothing. The evidence, what it cost, why it decided, and every risk check it passed or failed." |
| 4 | 15 | `Risk limits` panel, then a `risk_block` card if there is one. | "The model never touches money. It only returns a decision. This code decides: size, daily spend, exposure, slippage, confidence." |
| 5 | 15 | Terminal: `pnpm agent kill`, then `pnpm agent once`. Reload the dashboard. | "One command stops everything. Payments, buys and sells stop on the next cycle." Then `pnpm agent resume`. |
| 6 | 12 | `Positions` and P&L, then the wallet on Basescan. | "Real positions and real P&L, losses included. The wallet is public." |
| 7 | 8 | Top of page again | "Experimental. Not investment advice. Small amounts. Results may be losses." |

## If the feed is quiet

Weekends and evenings US time are busiest. To force activity for the camera:

```bash
DRY_RUN=false pnpm agent once --force     # fetch every source now
```

## Checklist before uploading

- [ ] Under 2 minutes, sound is clear, captions readable.
- [ ] A payment and a decision card are both visible.
- [ ] The kill switch is shown working.
- [ ] The dashboard URL is readable on screen.
