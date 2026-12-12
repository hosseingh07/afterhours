import { quoteExactIn, readNativeBalance, swapExactInput, STOCK_DECIMALS, UNISWAP_V3, USDC, USDC_DECIMALS, type StockMarket, type StockToken } from "@afterhours/chain";
import type { Clients } from "@afterhours/chain";
import { formatUnits } from "viem";
import type { Limits } from "./config.ts";
import { applySlippage, assessQuote } from "./risk.ts";

/** Gas on Base costs a fraction of a cent; this is a generous floor for an approval plus a swap. */
export const MIN_ETH_FOR_GAS = 0.0005;

export interface ExecDeps {
  clients: Clients;
  limits: Limits;
  /** No transaction is built or sent. The on-chain quote is used as the simulated fill. */
  dryRun: boolean;
}

export interface ExecutedTrade {
  ticker: string;
  side: "buy" | "sell";
  /** Whole tokens. */
  qty: number;
  priceUsd: number;
  valueUsd: number;
  simulated: boolean;
  reason: string;
  txHash: string | null;
  approvalTxHash: string | null;
  minOut: string;
  impactPct: number;
  pool: string | null;
}

/** The quote failed a guard, so nothing was sent. */
export class ExecutionRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecutionRejected";
  }
}

/**
 * The only place tokens move. Order of operations:
 * quote → slippage guard → (live only) gas check → swap with a hard minimum output.
 * In dry-run the quote itself is the fill.
 */
export async function executeTrade(
  deps: ExecDeps,
  params: { stock: StockToken; market: StockMarket; side: "buy" | "sell"; sizeUsd?: number; qty?: number; reason: string },
): Promise<ExecutedTrade> {
  const { publicClient, walletClient, address } = deps.clients;
  const { stock, market } = params;
  const buy = params.side === "buy";
  const mark = market.mark;
  if (mark === null || !(mark > 0)) throw new ExecutionRejected("the pool did not return a usable price");

  const amountIn = buy
    ? BigInt(Math.floor((params.sizeUsd ?? 0) * 10 ** USDC_DECIMALS))
    : BigInt(Math.floor((params.qty ?? 0) * 10 ** STOCK_DECIMALS));
  if (amountIn <= 0n) throw new ExecutionRejected("trade amount rounds to zero");
  const tokenIn = buy ? USDC : stock.address;
  const tokenOut = buy ? stock.address : USDC;

  const quotedOut = await quoteExactIn(publicClient, { tokenIn, tokenOut, fee: stock.poolFee, amountIn });
  const assessment = assessQuote({ side: params.side, amountIn, amountOut: quotedOut, mark, maxImpactPct: deps.limits.maxPriceImpactPct });
  if (!assessment.ok) throw new ExecutionRejected(assessment.reason);

  const minOut = applySlippage(quotedOut, deps.limits.maxSlippageBps);
  let amountInUsed = amountIn;
  let amountOut = quotedOut;
  let txHash: string | null = null;
  let approvalTxHash: string | null = null;

  if (!deps.dryRun) {
    if (!walletClient || !address) throw new ExecutionRejected("live mode requested but no wallet is configured");
    const gas = await readNativeBalance(publicClient, address);
    if (gas.eth < MIN_ETH_FOR_GAS) {
      throw new ExecutionRejected(`wallet holds ${gas.eth} ETH; at least ${MIN_ETH_FOR_GAS} ETH is needed for gas`);
    }
    const receipt = await swapExactInput(
      { publicClient, walletClient, accountAddress: address, dataSuffix: deps.clients.dataSuffix ?? null },
      { tokenIn, tokenOut, poolFee: stock.poolFee, amountIn, minOut },
    );
    amountInUsed = receipt.amountIn;
    amountOut = receipt.amountOut;
    txHash = receipt.txHash;
    approvalTxHash = receipt.approvalTxHash;
  }

  const usdc = Number(formatUnits(buy ? amountInUsed : amountOut, USDC_DECIMALS));
  const tokens = Number(formatUnits(buy ? amountOut : amountInUsed, STOCK_DECIMALS));
  return {
    ticker: stock.ticker,
    side: params.side,
    qty: tokens,
    priceUsd: usdc / tokens,
    valueUsd: usdc,
    simulated: deps.dryRun,
    reason: params.reason,
    txHash,
    approvalTxHash,
    minOut: minOut.toString(),
    impactPct: assessment.impactPct,
    pool: market.pool,
  };
}

export { UNISWAP_V3 };
