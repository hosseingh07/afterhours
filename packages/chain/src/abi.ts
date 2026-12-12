import { parseAbi } from "viem";

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
]);

/** Chainlink V3 aggregator proxy. The NAV feeds freeze off-hours, so `updatedAt` matters. */
export const navFeedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId,int256 answer,uint256 startedAt,uint256 updatedAt,uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
]);

export const uniswapV3FactoryAbi = parseAbi([
  "function getPool(address,address,uint24) view returns (address)",
]);

export const uniswapV3PoolAbi = parseAbi([
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint32,bool)",
]);

export const quoterV2Abi = parseAbi([
  "function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut)",
]);

/**
 * SwapRouter02 as deployed at 0x2626…e481: the deadline-less router that the Universal Router
 * calls. Verified against the contract itself: its dispatcher carries selector 0x04e45aaf
 * = exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) and not
 * 0x414bf389, which is the older v3 SwapRouter signature with a `deadline` field.
 */
export const swapRouter02Abi = parseAbi([
  "function factory() view returns (address)",
  "function WETH9() view returns (address)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)",
]);
