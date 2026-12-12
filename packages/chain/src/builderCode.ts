import { Attribution } from "ox/erc8021";
import type { Address, Hex } from "viem";
import { BUILDER_CODE_API } from "./constants.ts";

const BUILDER_CODE_PATTERN = /^bc_[a-z0-9]+$/i;

export function looksLikeBuilderCode(code: unknown): code is string {
  return typeof code === "string" && BUILDER_CODE_PATTERN.test(code);
}

/**
 * ERC-8021 suffix that tags every transaction with the Builder Code.
 * Contracts ignore the trailing bytes; Base's indexer reads them.
 */
export function builderDataSuffix(code: string): Hex {
  if (!looksLikeBuilderCode(code)) {
    throw new Error(`Not a Builder Code: "${code}"`);
  }
  return Attribution.toDataSuffix({ codes: [code] });
}

/**
 * Asks Base for the Builder Code bound to a wallet. The endpoint is public and
 * returns the same code for the same wallet every time, so it is safe on each start.
 */
export async function fetchBuilderCode(
  walletAddress: Address,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(BUILDER_CODE_API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ walletAddress }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Builder Code request failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as { builderCode?: unknown };
  if (!looksLikeBuilderCode(data.builderCode)) {
    throw new Error("Builder Code response did not contain a builderCode");
  }
  return data.builderCode;
}
