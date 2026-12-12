import { createPublicClient, createWalletClient, http } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount, type Address, type PrivateKeyAccount } from "viem/accounts";
import type { Hex } from "viem";

type Transport = ReturnType<typeof http>;

function makePublic(transport: Transport) {
  return createPublicClient({ chain: base, transport });
}

function makeWallet(transport: Transport, account: PrivateKeyAccount, dataSuffix?: Hex) {
  return createWalletClient({ chain: base, transport, account, ...(dataSuffix ? { dataSuffix } : {}) });
}

/** Exact client types, derived from the factories above so they can never drift from viem. */
export type ChainPublicClient = ReturnType<typeof makePublic>;
export type ChainWalletClient = ReturnType<typeof makeWallet>;

export interface Clients {
  publicClient: ChainPublicClient;
  /** Null in dry-run mode: nothing can be signed or sent. */
  walletClient: ChainWalletClient | null;
  account: PrivateKeyAccount | null;
  address: Address | null;
  /** The suffix the wallet client appends to every transaction it sends. Null in dry-run. */
  dataSuffix: Hex | null;
}

export interface CreateClientsOptions {
  rpcUrl: string;
  privateKey?: string | null;
  /** ERC-8021 Builder Code suffix appended to every transaction this wallet sends. */
  dataSuffix?: Hex | null;
}

/** Normalises a key given with or without the 0x prefix. Returns null for empty input. */
export function normalizePrivateKey(raw: string | null | undefined): Hex | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const hex = value.startsWith("0x") ? value : `0x${value}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("AGENT_PRIVATE_KEY must be a 32-byte hex private key");
  }
  return hex as Hex;
}

export function createClients(options: CreateClientsOptions): Clients {
  const transport = http(options.rpcUrl, { timeout: 20_000, retryCount: 2 });
  const publicClient = makePublic(transport);
  const privateKey = normalizePrivateKey(options.privateKey);
  if (!privateKey) {
    return { publicClient, walletClient: null, account: null, address: null, dataSuffix: null };
  }
  const account = privateKeyToAccount(privateKey);
  const dataSuffix = options.dataSuffix ?? null;
  const walletClient = makeWallet(transport, account, dataSuffix ?? undefined);
  return { publicClient, walletClient, account, address: account.address, dataSuffix };
}
