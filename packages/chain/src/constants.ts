import type { Address } from "viem";

/**
 * Everything below was verified, not recalled.
 *
 * - Token and NAV feed addresses come from the official Tokenized Stocks API
 *   (metadata + nav-feeds endpoints) and were read back on-chain (symbol, decimals,
 *   latestRoundData) before being pinned here.
 * - Uniswap v3 addresses are verified on-chain by `pnpm agent verify-chain`
 *   (router.factory() === factory, router.WETH9() === WETH, pools hold liquidity, and the
 *   real router decodes our swap calldata for every token in both directions).
 *
 * Re-run `pnpm agent verify-chain` after touching this file. Verified 2026-12-11.
 */

export const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const USDC_DECIMALS = 6;
export const WETH: Address = "0x4200000000000000000000000000000000000006";

export const UNISWAP_V3: { factory: Address; swapRouter02: Address; quoterV2: Address } = {
  factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
};

/** Coinbase tokenized stocks all use 8 decimals (B20 tokens). */
export const STOCK_DECIMALS = 8;

export interface StockToken {
  /** Tokenized-stock ticker, e.g. NVDAc. */
  ticker: string;
  /** Underlying equity ticker, used for news and earnings lookups. */
  stock: string;
  name: string;
  address: Address;
  navFeed: Address;
  /** Uniswap v3 pool fee (hundredths of a bip) for the TOKEN/USDC pool. */
  poolFee: number;
}

export const UNIVERSE: readonly StockToken[] = [
  {
    ticker: "NVDAc",
    stock: "NVDA",
    name: "NVIDIA",
    address: "0xb20000000000000000000078ee7ce2fE4908108C",
    navFeed: "0x04689a41629776563E6822F76f2e57D148d28513",
    poolFee: 3000,
  },
  {
    ticker: "AAPLc",
    stock: "AAPL",
    name: "Apple",
    address: "0xb200000000000000000000C2e324d24d7eEcd1fb",
    navFeed: "0x787f13dEa48Db0897CbCDD985de77809D837F988",
    poolFee: 3000,
  },
  {
    ticker: "METAc",
    stock: "META",
    name: "Meta Platforms",
    address: "0xb2000000000000000000008bC8786B856E61707C",
    navFeed: "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",
    poolFee: 3000,
  },
  {
    ticker: "GOOGLc",
    stock: "GOOGL",
    name: "Alphabet",
    address: "0xb2000000000000000000002D0BA3164cc74f58B7",
    navFeed: "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",
    poolFee: 3000,
  },
];

export const BUILDER_CODE_API = "https://api.base.dev/v1/agents/builder-codes";

export function explorerTx(hash: string): string {
  return `https://basescan.org/tx/${hash}`;
}

export function explorerAddress(address: string): string {
  return `https://basescan.org/address/${address}`;
}
