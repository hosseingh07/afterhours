import { Attribution } from "ox/erc8021";
import type { Hex } from "viem";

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
