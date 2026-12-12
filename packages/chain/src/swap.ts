import type { Address, Hash, Hex } from "viem";
import { base } from "viem/chains";
import { erc20Abi, swapRouter02Abi } from "./abi.ts";
import type { ChainPublicClient, ChainWalletClient } from "./client.ts";
import { UNISWAP_V3 } from "./constants.ts";
import { readTokenAllowance } from "./market.ts";

export interface SwapContext {
  publicClient: ChainPublicClient;
  walletClient: ChainWalletClient;
  accountAddress: Address;
  /** Appended to the calldata in the pre-flight simulation, exactly as it will be when sent. */
  dataSuffix: Hex | null;
}

export interface SwapPlan {
  tokenIn: Address;
  tokenOut: Address;
  poolFee: number;
  amountIn: bigint;
  /** The transaction reverts if less than this is received. Always derived from a fresh quote minus the slippage budget. */
  minOut: bigint;
}

export interface SwapReceipt {
  txHash: Hash;
  approvalTxHash: Hash | null;
  amountIn: bigint;
  amountOut: bigint;
  gasUsed: bigint;
  blockNumber: bigint | null;
}

/** viem errors carry a short, human-readable message; everything else falls back to String(). */
function describeError(error: unknown): string {
  if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") return error.shortMessage;
  return error instanceof Error ? error.message : String(error);
}

export class SwapError extends Error {
  readonly stage: string;
  constructor(stage: string, message: string) {
    super(`${stage}: ${message}`);
    this.name = "SwapError";
    this.stage = stage;
  }
}

/** Approves exactly what the swap needs when the current allowance is too small. */
export async function ensureAllowance(
  ctx: SwapContext,
  token: Address,
  amount: bigint,
  options: { receiptTimeoutMs?: number } = {},
): Promise<Hash | null> {
  const allowance = await readTokenAllowance(ctx.publicClient, token, ctx.accountAddress, UNISWAP_V3.swapRouter02);
  if (allowance >= amount) return null;
  if (allowance > 0n) {
    // Some tokens reject a non-zero-to-non-zero change; reset first.
    const reset = await ctx.walletClient.writeContract({
      chain: base,
      address: token,
      abi: erc20Abi,
      functionName: "approve",
      args: [UNISWAP_V3.swapRouter02, 0n],
    });
    await ctx.publicClient.waitForTransactionReceipt({ hash: reset, timeout: options.receiptTimeoutMs ?? 60_000 });
  }
  const hash = await ctx.walletClient.writeContract({
    chain: base,
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [UNISWAP_V3.swapRouter02, amount],
  });
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash, timeout: options.receiptTimeoutMs ?? 60_000 });
  if (receipt.status !== "success") throw new SwapError("approve", "the approval transaction reverted");
  return hash;
}

/**
 * Swaps an exact input through Uniswap v3 SwapRouter02. Amounts are measured from the
 * wallet's own balance deltas, so they stay correct whatever the pool emits.
 * The ERC-8021 Builder Code suffix rides along automatically: it is set on the wallet client.
 * This router has no deadline parameter, so a slow transaction can only fill inside the
 * slippage band the caller chose (minOut); it can never spend more than amountIn.
 */
export async function swapExactInput(
  ctx: SwapContext,
  plan: SwapPlan,
  options: { receiptTimeoutMs?: number } = {},
): Promise<SwapReceipt> {
  const { tokenIn, tokenOut } = plan;
  const me = ctx.accountAddress;
  const [inBefore, outBefore] = await Promise.all([
    ctx.publicClient.readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
    ctx.publicClient.readContract({ address: tokenOut, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
  ]);
  if (inBefore < plan.amountIn) {
    throw new SwapError("preflight", `wallet holds less of the input token than the swap needs (${inBefore.toString()} < ${plan.amountIn.toString()})`);
  }

  const approvalTxHash = await ensureAllowance(ctx, tokenIn, plan.amountIn, options);
  if (approvalTxHash) {
    const approved = await readTokenAllowance(ctx.publicClient, tokenIn, me, UNISWAP_V3.swapRouter02);
    if (approved < plan.amountIn) throw new SwapError("approve", "allowance did not reach the swap amount");
  }

  const args = {
    tokenIn,
    tokenOut,
    fee: plan.poolFee,
    recipient: me,
    amountIn: plan.amountIn,
    amountOutMinimum: plan.minOut,
    sqrtPriceLimitX96: 0n,
  } as const;

  // estimateGas really executes the swap against latest state: any revert shows up here, before a wei is spent.
  let estimated: bigint;
  try {
    estimated = await ctx.publicClient.estimateContractGas({
      account: me,
      address: UNISWAP_V3.swapRouter02,
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [args],
      ...(ctx.dataSuffix ? { dataSuffix: ctx.dataSuffix } : {}),
    });
  } catch (error) {
    throw new SwapError("simulate", describeError(error));
  }

  const txHash = await ctx.walletClient.writeContract({
    account: ctx.walletClient.account,
    address: UNISWAP_V3.swapRouter02,
    abi: swapRouter02Abi,
    functionName: "exactInputSingle",
    args: [args],
    gas: (estimated * 130n) / 100n + 60_000n,
  });
  const receipt = await ctx.publicClient.waitForTransactionReceipt({
    hash: txHash,
    timeout: options.receiptTimeoutMs ?? 120_000,
  });
  if (receipt.status !== "success") throw new SwapError("swap", `transaction reverted: ${txHash}`);

  const [inAfter, outAfter] = await Promise.all([
    ctx.publicClient.readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
    ctx.publicClient.readContract({ address: tokenOut, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
  ]);
  const amountIn = inBefore - inAfter;
  const amountOut = outAfter - outBefore;
  if (amountOut < plan.minOut) {
    throw new SwapError("postcheck", `received ${amountOut.toString()} but the minimum was ${plan.minOut.toString()} (${txHash})`);
  }
  return { txHash, approvalTxHash, amountIn, amountOut, gasUsed: receipt.gasUsed, blockNumber: receipt.blockNumber };
}
