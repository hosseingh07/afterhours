import { type Address, formatEther, formatUnits } from "viem";
import { erc20Abi, navFeedAbi, quoterV2Abi, uniswapV3FactoryAbi, uniswapV3PoolAbi } from "./abi.ts";
import type { ChainPublicClient } from "./client.ts";
import { STOCK_DECIMALS, UNISWAP_V3, USDC, USDC_DECIMALS, type StockToken } from "./constants.ts";

export interface NavReading {
  price: number | null;
  updatedAt: Date | null;
  ageSeconds: number | null;
  roundId: string | null;
}

/** Reads the Chainlink NAV feed. Off-hours the feed is frozen by design, so the age is part of the result. */
export async function readNav(publicClient: ChainPublicClient, feed: Address, now = new Date()): Promise<NavReading> {
  try {
    const [round, decimals] = await Promise.all([
      publicClient.readContract({ address: feed, abi: navFeedAbi, functionName: "latestRoundData" }),
      publicClient.readContract({ address: feed, abi: navFeedAbi, functionName: "decimals" }),
    ]);
    const [, answer, , updatedAt] = round;
    const updated = updatedAt > 0n ? new Date(Number(updatedAt) * 1000) : null;
    return {
      price: answer > 0n ? Number(formatUnits(answer, decimals)) : null,
      updatedAt: updated,
      ageSeconds: updated ? Math.max(0, Math.round((now.getTime() - updated.getTime()) / 1000)) : null,
      roundId: String(round[0]),
    };
  } catch {
    return { price: null, updatedAt: null, ageSeconds: null, roundId: null };
  }
}

export interface PoolState {
  address: Address | null;
  sqrtPriceX96: bigint | null;
  stockIsToken0: boolean | null;
  liquidity: bigint | null;
  factory: Address | null;
}

export async function readUsdcPool(publicClient: ChainPublicClient, stock: StockToken): Promise<PoolState> {
  const empty: PoolState = { address: null, sqrtPriceX96: null, stockIsToken0: null, liquidity: null, factory: null };
  try {
    const pool = await publicClient.readContract({
      address: UNISWAP_V3.factory,
      abi: uniswapV3FactoryAbi,
      functionName: "getPool",
      args: [stock.address, USDC, stock.poolFee],
    });
    if (!pool || /^0x0+$/.test(pool)) return empty;
    const [token0, slot0, liquidity, factory] = await publicClient.multicall({
      contracts: [
        { address: pool, abi: uniswapV3PoolAbi, functionName: "token0" },
        { address: pool, abi: uniswapV3PoolAbi, functionName: "slot0" },
        { address: pool, abi: uniswapV3PoolAbi, functionName: "liquidity" },
        { address: pool, abi: uniswapV3PoolAbi, functionName: "factory" },
      ],
      allowFailure: true,
    });
    return {
      address: pool,
      sqrtPriceX96: slot0.status === "success" ? slot0.result[0] : null,
      stockIsToken0: token0.status === "success" ? token0.result.toLowerCase() === stock.address.toLowerCase() : null,
      liquidity: liquidity.status === "success" ? liquidity.result : null,
      factory: factory.status === "success" ? factory.result : null,
    };
  } catch {
    return empty;
  }
}

/** Mid price in USDC per stock token, straight from the pool's sqrtPriceX96. */
export function spotPriceFromSqrtPrice(sqrtPriceX96: bigint, stockIsToken0: boolean): number {
  const raw = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  // raw is token1 per token0 in integer units; stock tokens have 8 decimals and USDC has 6, hence the 10^2 factor either way.
  const scale = 10 ** (STOCK_DECIMALS - USDC_DECIMALS);
  return stockIsToken0 ? raw * scale : scale / raw;
}

/** On-chain quote for an exact input amount. Returns 0n when no liquidity is available. */
export async function quoteExactIn(
  publicClient: ChainPublicClient,
  params: { tokenIn: Address; tokenOut: Address; fee: number; amountIn: bigint },
): Promise<bigint> {
  try {
    return await publicClient.readContract({
      address: UNISWAP_V3.quoterV2,
      abi: quoterV2Abi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn: params.tokenIn, tokenOut: params.tokenOut, amountIn: params.amountIn, fee: params.fee, sqrtPriceLimitX96: 0n }],
    });
  } catch {
    return 0n;
  }
}

/** USDC paid or received per one whole stock token. NaN when either amount is zero. */
export function quotePrice(stockAmount: bigint, usdcAmount: bigint): number {
  if (stockAmount <= 0n || usdcAmount <= 0n) return Number.NaN;
  return Number(formatUnits(usdcAmount, USDC_DECIMALS)) / Number(formatUnits(stockAmount, STOCK_DECIMALS));
}

export interface StockMarket {
  ticker: string;
  token: Address;
  pool: Address | null;
  poolFee: number;
  poolLiquidity: string | null;
  nav: NavReading;
  /** Pool mid price. */
  spot: number | null;
  /** USDC per token when buying a small amount, fee included. */
  ask: number | null;
  /** USDC per token when selling a small amount, fee included. */
  bid: number | null;
  /** (bid + ask) / 2 — used for valuation and for every price guard. */
  mark: number | null;
  spreadBps: number | null;
}

export async function readStockMarket(
  publicClient: ChainPublicClient,
  stock: StockToken,
  options: { probeUsd?: number; now?: Date } = {},
): Promise<StockMarket> {
  const probeUsd = options.probeUsd ?? 5;
  const nav = await readNav(publicClient, stock.navFeed, options.now);
  const pool = await readUsdcPool(publicClient, stock);
  const base: StockMarket = {
    ticker: stock.ticker,
    token: stock.address,
    pool: pool.address,
    poolFee: stock.poolFee,
    poolLiquidity: pool.liquidity?.toString() ?? null,
    nav,
    spot: null,
    ask: null,
    bid: null,
    mark: null,
    spreadBps: null,
  };
  if (!pool.address || pool.sqrtPriceX96 === null || pool.stockIsToken0 === null) return base;

  const probeIn = BigInt(Math.round(probeUsd * 10 ** USDC_DECIMALS));
  const tokensOut = await quoteExactIn(publicClient, { tokenIn: USDC, tokenOut: stock.address, fee: stock.poolFee, amountIn: probeIn });
  const sellOut = tokensOut > 0n
    ? await quoteExactIn(publicClient, { tokenIn: stock.address, tokenOut: USDC, fee: stock.poolFee, amountIn: tokensOut })
    : 0n;

  const ask = tokensOut > 0n ? probeUsd / Number(formatUnits(tokensOut, STOCK_DECIMALS)) : null;
  const bid = tokensOut > 0n && sellOut > 0n ? quotePrice(tokensOut, sellOut) : null;
  const mark = ask !== null && bid !== null && Number.isFinite(ask) && Number.isFinite(bid) ? (ask + bid) / 2 : null;
  return {
    ...base,
    spot: spotPriceFromSqrtPrice(pool.sqrtPriceX96, pool.stockIsToken0),
    ask,
    bid,
    mark,
    spreadBps: mark !== null && bid !== null && ask !== null ? Math.round(((ask - bid) / mark) * 10_000) : null,
  };
}

export async function readTokenBalance(publicClient: ChainPublicClient, token: Address, owner: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
}

export async function readNativeBalance(publicClient: ChainPublicClient, owner: Address): Promise<{ wei: bigint; eth: number }> {
  const wei = await publicClient.getBalance({ address: owner });
  return { wei, eth: Number(formatEther(wei)) };
}

export async function readUsdcBalance(publicClient: ChainPublicClient, owner: Address): Promise<{ units: bigint; usd: number }> {
  const units = await readTokenBalance(publicClient, USDC, owner);
  return { units, usd: Number(formatUnits(units, USDC_DECIMALS)) };
}

export async function readTokenAllowance(publicClient: ChainPublicClient, token: Address, owner: Address, spender: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
}

export async function readTokenSymbol(publicClient: ChainPublicClient, token: Address): Promise<string | null> {
  try {
    return await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" });
  } catch {
    return null;
  }
}

export async function readTokenDecimals(publicClient: ChainPublicClient, token: Address): Promise<number | null> {
  try {
    return await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
  } catch {
    return null;
  }
}
