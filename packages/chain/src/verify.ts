import { BaseError, ContractFunctionRevertedError, parseAbi, type Hex } from "viem";
import { erc20Abi, swapRouter02Abi } from "./abi.ts";
import type { ChainPublicClient } from "./client.ts";
import { UNISWAP_V3, UNIVERSE, USDC, USDC_DECIMALS, WETH, type StockToken } from "./constants.ts";
import { readStockMarket, readTokenDecimals, readTokenSymbol } from "./market.ts";

export interface VerificationLine {
  check: string;
  ok: boolean;
  detail: string;
}

export interface VerificationReport {
  ok: boolean;
  lines: VerificationLine[];
}

// The router's own errors, so a simulation can tell "pool missing" from "caller has no funds".
const routerErrorsAbi = [...swapRouter02Abi, ...parseAbi(["error PoolNotFoundError()"])] as const;

/**
 * Simulates the exact call the executor sends, from an address that holds nothing.
 * The router must decode the calldata, find the pool, run the swap math and only then
 * fail on the token transfer. Any other outcome means the calldata or the pool is wrong.
 * Read-only: nothing is signed or sent.
 */
export async function routerAcceptsSwap(
  publicClient: ChainPublicClient,
  params: { tokenIn: Hex; tokenOut: Hex; fee: number },
): Promise<{ ok: boolean; detail: string }> {
  const probe = "0x0000000000000000000000000000000000000001" as const;
  try {
    await publicClient.simulateContract({
      address: UNISWAP_V3.swapRouter02,
      abi: routerErrorsAbi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: params.tokenIn,
          tokenOut: params.tokenOut,
          fee: params.fee,
          recipient: probe,
          amountIn: 10n ** BigInt(USDC_DECIMALS),
          amountOutMinimum: 0n,
          sqrtPriceLimitX96: 0n,
        },
      ],
      account: probe,
    });
    return { ok: false, detail: "the simulation did not revert, which is impossible without funds" };
  } catch (error) {
    const reverted =
      error instanceof BaseError ? (error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null) : null;
    const data = reverted?.data;
    const name = data && typeof data === "object" && "errorName" in data ? data.errorName : null;
    if (!data) return { ok: false, detail: "router reverted without a reason (unknown function or pool)" };
    if (name === "PoolNotFoundError") return { ok: false, detail: "no pool for this token pair and fee" };
    const why = name ?? String(data);
    return { ok: true, detail: `router reached the token transfer (${why}), as expected without funds` };
  }
}

/**
 * Checks every pinned address against the chain itself. Run it before going live
 * and after touching constants.ts. Read-only: it never needs a wallet.
 */
export async function verifyChain(
  publicClient: ChainPublicClient,
  options: { probeUsd?: number } = {},
): Promise<VerificationReport> {
  const lines: VerificationLine[] = [];
  const add = (check: string, ok: boolean, detail: string) => lines.push({ check, ok, detail });
  const same = (a: string | null | undefined, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

  const [factory, weth9] = await Promise.all([
    publicClient.readContract({ address: UNISWAP_V3.swapRouter02, abi: swapRouter02Abi, functionName: "factory" }).catch(() => null),
    publicClient.readContract({ address: UNISWAP_V3.swapRouter02, abi: swapRouter02Abi, functionName: "WETH9" }).catch(() => null),
  ]);
  add("uniswap.router", same(factory, UNISWAP_V3.factory) && same(weth9, WETH), `factory=${factory} WETH9=${weth9}`);

  const usdcDecimals = await readTokenDecimals(publicClient, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const);
  add("usdc.decimals", usdcDecimals === USDC_DECIMALS, `decimals=${usdcDecimals}`);

  for (const stock of UNIVERSE as readonly StockToken[]) {
    const [symbol, decimals, market] = await Promise.all([
      readTokenSymbol(publicClient, stock.address),
      readTokenDecimals(publicClient, stock.address),
      readStockMarket(publicClient, stock, { probeUsd: options.probeUsd }),
    ]);
    add(`${stock.ticker}.token`, symbol === stock.ticker && decimals === 8, `symbol=${symbol} decimals=${decimals} address=${stock.address}`);
    add(`${stock.ticker}.pool`, market.pool !== null && market.spot !== null, `pool=${market.pool ?? "none"} spot=${market.spot?.toFixed(4) ?? "n/a"} liquidity=${market.poolLiquidity ?? "n/a"}`);
    add(
      `${stock.ticker}.quotes`,
      market.bid !== null && market.ask !== null && market.spreadBps !== null,
      `bid=${market.bid?.toFixed(4) ?? "n/a"} ask=${market.ask?.toFixed(4) ?? "n/a"} spread=${market.spreadBps ?? "n/a"} bps`,
    );
    add(
      `${stock.ticker}.nav`,
      market.nav.price !== null && market.nav.price > 0,
      `nav=${market.nav.price?.toFixed(4) ?? "n/a"} updatedAt=${market.nav.updatedAt?.toISOString() ?? "n/a"}`,
    );
    const [buy, sell] = await Promise.all([
      routerAcceptsSwap(publicClient, { tokenIn: USDC, tokenOut: stock.address, fee: stock.poolFee }),
      routerAcceptsSwap(publicClient, { tokenIn: stock.address, tokenOut: USDC, fee: stock.poolFee }),
    ]);
    add(`${stock.ticker}.router`, buy.ok && sell.ok, buy.ok ? sell.detail : buy.detail);
  }
  return { ok: lines.every((line) => line.ok), lines };
}
