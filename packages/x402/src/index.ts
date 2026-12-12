import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import type { PaymentRequirements } from "@x402/fetch";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { BuilderCodeClientExtension } from "@x402/extensions/builder-code";
import type { ChainPublicClient, ChainWalletClient } from "@afterhours/chain";
import { USDC } from "@afterhours/chain";
import type { Address } from "viem";

export const BASE_NETWORK = "eip155:8453";

export interface PaymentRecord {
  url: string;
  serviceName: string;
  network: string;
  /** USDC base units as a decimal string, so the record survives being stored as JSON. */
  amountUnits: string;
  amountUsdc: number;
  txHash: string | null;
  latencyMs: number;
}

export interface PaidResult {
  response: Response;
  /** Null when the resource answered without asking for payment. */
  payment: PaymentRecord | null;
}

/** Thrown before anything is signed when a request costs more than the agent may pay. */
export class BudgetExceededError extends Error {
  readonly requestedUsdc: number;
  readonly limitUsdc: number;
  constructor(requestedUnits: bigint, limitUnits: bigint) {
    super(`Request costs ${toUsdc(requestedUnits)} USDC but only ${toUsdc(limitUnits)} USDC is allowed`);
    this.name = "BudgetExceededError";
    this.requestedUsdc = toUsdc(requestedUnits);
    this.limitUsdc = toUsdc(limitUnits);
  }
}

/** Thrown when the server only accepts assets, networks or schemes this agent does not use. */
export class UnsupportedPaymentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "UnsupportedPaymentError";
  }
}

export interface PaidFetcherOptions {
  walletClient: ChainWalletClient;
  publicClient: ChainPublicClient;
  /** Hard ceiling for a single request, in USDC base units (1 USDC = 1_000_000). */
  maxPerRequestUnits: bigint;
  /** How much is left of the agent's payment budget right now. Queried before every payment. */
  remainingBudgetUnits: () => bigint;
  /** The project's Builder Code, from `.env`. It is sent with every payment. */
  builderCode?: string;
  network?: string;
  asset?: Address;
}

export type PaidFetch = (url: string, init?: RequestInit) => Promise<PaidResult>;

function toUsdc(units: bigint): number {
  return Number(units) / 1e6;
}

interface SettleResponseShape {
  success?: boolean;
  transaction?: string;
  amount?: string;
  errorReason?: string;
  errorMessage?: string;
}

/**
 * Wraps fetch so that an HTTP 402 is paid automatically in USDC on Base.
 *
 * The budget is enforced in the requirement selector, which runs before the
 * payment is signed: an over-budget request throws instead of paying.
 */
export function createPaidFetcher(options: PaidFetcherOptions): PaidFetch {
  const network = (options.network ?? BASE_NETWORK) as `${string}:${string}`;
  const asset = (options.asset ?? USDC) as Address;
  // A holder object: the selector is a closure, so plain narrowing would miss its assignment.
  const state: { selected: PaymentRequirements | null } = { selected: null };
  // Read through a function so the declared union survives (a direct read would be narrowed to the last assignment).
  const readSelected = (): PaymentRequirements | null => state.selected;

  const selectRequirements = (_version: number, requirements: PaymentRequirements[]): PaymentRequirements => {
    const usable = requirements.filter(
      (r) => r.network === network && r.scheme === "exact" && r.asset.toLowerCase() === asset.toLowerCase(),
    );
    if (usable.length === 0) {
      throw new UnsupportedPaymentError(
        `No supported payment option (want ${network} exact ${asset}); offered: ${requirements.map((r) => `${r.scheme}@${r.network}`).join(", ") || "none"}`,
      );
    }
    const chosen = [...usable].sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1))[0]!;
    const amount = BigInt(chosen.amount);
    const limit = options.maxPerRequestUnits < options.remainingBudgetUnits() ? options.maxPerRequestUnits : options.remainingBudgetUnits();
    if (amount > limit) throw new BudgetExceededError(amount, limit);
    state.selected = chosen;
    return chosen;
  };

  const walletClient = options.walletClient;
  const signer = toClientEvmSigner(
    {
      address: walletClient.account.address,
      signTypedData: (message) => walletClient.signTypedData(message as never),
    },
    options.publicClient as unknown as NonNullable<Parameters<typeof toClientEvmSigner>[1]>,
  );
  const client = new x402Client(selectRequirements)
    .register(network, new ExactEvmScheme(signer))
    // The selector above is the single place that decides what may be paid.
    .setSpendControls(false);
  // A payment transaction is signed and sent by the facilitator, so the code cannot be appended here.
  // The x402 builder-code extension carries it in the payment payload and the facilitator stamps it on the settlement.
  if (options.builderCode) client.registerExtension(new BuilderCodeClientExtension(options.builderCode));
  const fetchWithPayment = wrapFetchWithPayment(globalThis.fetch, client);

  return async (url: string, init: RequestInit = {}) => {
    state.selected = null;
    const started = Date.now();
    let response: Response;
    try {
      response = await fetchWithPayment(url, init);
    } catch (error) {
      // The SDK drops requirements on other networks/schemes before the selector runs. Same outcome, one error type.
      const cause = (error as { cause?: { message?: string } })?.cause?.message ?? "";
      if (error instanceof Error && /no network\/scheme registered/i.test(`${error.message} ${cause}`)) {
        throw new UnsupportedPaymentError(`No supported payment option (want ${network} exact ${asset}): the server asked for another network or scheme`, { cause: error });
      }
      throw error;
    }
    const latencyMs = Date.now() - started;
    const selected = readSelected();
    if (response.status === 402 || !selected) return { response, payment: null };

    let settled: SettleResponseShape | null = null;
    const header = response.headers.get("PAYMENT-RESPONSE") ?? response.headers.get("X-PAYMENT-RESPONSE");
    if (header) {
      try {
        settled = decodePaymentResponseHeader(header) as SettleResponseShape;
      } catch {
        settled = null;
      }
    }
    if (!settled?.success || !settled.transaction) {
      throw new Error(
        `Payment was not settled for ${url}${settled?.errorMessage ? `: ${settled.errorMessage}` : ""}`,
      );
    }
    const amountUnits = BigInt(settled.amount ?? selected.amount);
    return {
      response,
      payment: {
        url,
        serviceName: response.headers.get("x-payment-service") ?? hostOf(url),
        network: selected.network,
        amountUnits: amountUnits.toString(),
        amountUsdc: toUsdc(amountUnits),
        txHash: settled.transaction,
        latencyMs,
      },
    };
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export interface PaymentTerms {
  network: string;
  scheme: string;
  asset: string;
  amountUnits: bigint;
  amountUsdc: number;
  description: string | null;
  serviceName: string | null;
}

/** Asks what a resource costs without paying. Returns null when the resource is free or unreachable. */
export async function probePaymentTerms(url: string, fetchImpl: typeof fetch = fetch): Promise<PaymentTerms | null> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  } catch {
    return null;
  }
  if (response.status !== 402) return null;
  let body: unknown = null;
  const header = response.headers.get("PAYMENT-REQUIRED") ?? response.headers.get("X-PAYMENT-REQUIRED");
  try {
    if (header) body = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    else body = await response.json();
  } catch {
    return null;
  }
  const parsed = body as { accepts?: PaymentRequirements[]; resource?: { description?: string; serviceName?: string } };
  const accept = parsed.accepts?.[0];
  if (!accept) return null;
  const amountUnits = BigInt(accept.amount);
  return {
    network: accept.network,
    scheme: accept.scheme,
    asset: accept.asset,
    amountUnits,
    amountUsdc: toUsdc(amountUnits),
    description: parsed.resource?.description ?? null,
    serviceName: parsed.resource?.serviceName ?? null,
  };
}
