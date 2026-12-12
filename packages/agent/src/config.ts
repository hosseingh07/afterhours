import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Hex } from "viem";

export const AGENT_NAME = "AfterHours";
export const AGENT_VERSION = "0.1.0";

/** Monorepo root, found from this file's location so commands work from any directory. */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface Limits {
  maxTradeUsd: number;
  minTradeUsd: number;
  maxDailyUsd: number;
  maxOpenExposureUsd: number;
  maxSlippageBps: number;
  maxX402DailyUsd: number;
  maxX402PerRequestUsd: number;
  minConfidence: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxHoldHours: number;
  maxChasePct: number;
  maxPriceImpactPct: number;
  maxSpreadBps: number;
  dailyLossLimitUsd: number;
  maxPositions: number;
  /** NAV feeds freeze overnight and on weekends; older than this is treated as unusable. */
  navMaxStaleHours: number;
  /** Optional exit before the next US regular open; 0 disables this rule for 24/7 trading. */
  closeBeforeOpenMinutes: number;
}

export type LlmProvider = "x402" | "openai" | "rules";

export interface LlmConfig {
  provider: LlmProvider;
  apiKey: string | null;
  baseUrl: string;
  model: string;
  /** Optional OpenAI-compatible endpoint paid per request with x402. */
  x402Url: string | null;
  x402Model: string | null;
}

export interface Config {
  network: "mainnet";
  rpcUrl: string;
  privateKey: Hex | null;
  /** True whenever there is no wallet or DRY_RUN is not explicitly false. Nothing is signed or sent. */
  dryRun: boolean;
  builderCode: string | null;
  killSwitchEnv: boolean;
  dataDir: string;
  dbFile: string;
  snapshotDir: string;
  replayFile: string | null;
  /** Dry-run only: pretend it is this moment (for testing after-hours behaviour at any time of day). */
  clockOverride: Date | null;
  /** Pretend USDC balance in dry-run, so simulated trades can pass the wallet check. */
  dryRunWalletUsd: number;
  llm: LlmConfig;
  limits: Limits;
  loop: {
    pollSeconds: number;
    newsPollMinutes: number;
    earningsPollMinutes: number;
    refPricePollMinutes: number;
    maxItemAgeMinutes: number;
  };
  publish: {
    mode: "none" | "git";
    branch: string;
    minIntervalSeconds: number;
  };
}

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Configuration problems:\n - ${problems.join("\n - ")}`);
    this.name = "ConfigError";
  }
}

type Env = Record<string, string | undefined>;

/** Loads `.env` from the repo root. Already-set environment variables win. */
export function loadEnvFile(root: string = REPO_ROOT): boolean {
  try {
    process.loadEnvFile(path.join(root, ".env"));
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(env: Env = process.env, root: string = REPO_ROOT): Config {
  const problems: string[] = [];

  const str = (key: string, fallback: string): string => {
    const value = env[key]?.trim();
    return value ? value : fallback;
  };
  const optional = (key: string): string | null => env[key]?.trim() || null;
  const bool = (key: string, fallback: boolean): boolean => {
    const value = env[key]?.trim().toLowerCase();
    if (!value) return fallback;
    if (["1", "true", "yes", "on"].includes(value)) return true;
    if (["0", "false", "no", "off"].includes(value)) return false;
    problems.push(`${key} must be true or false, got "${env[key]}"`);
    return fallback;
  };
  const num = (key: string, fallback: number, rule: { min?: number; max?: number; integer?: number } = {}): number => {
    const raw = env[key]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || (rule.min !== undefined && value < rule.min) || (rule.max !== undefined && value > rule.max)) {
      problems.push(`${key} must be a number${rule.min !== undefined ? ` >= ${rule.min}` : ""}${rule.max !== undefined ? ` <= ${rule.max}` : ""}, got "${raw}"`);
      return fallback;
    }
    return value;
  };
  const int = (key: string, fallback: number, rule: { min?: number; max?: number } = {}): number => {
    const value = num(key, fallback, rule);
    if (!Number.isInteger(value)) {
      problems.push(`${key} must be a whole number, got "${env[key]}"`);
      return fallback;
    }
    return value;
  };
  const resolve = (value: string): string => (path.isAbsolute(value) ? value : path.resolve(root, value));

  const network = str("NETWORK", "mainnet");
  if (network !== "mainnet") problems.push("NETWORK: only mainnet is supported (tokenized stocks and x402 resources exist on Base mainnet only)");

  let privateKey: Hex | null = null;
  const rawKey = optional("AGENT_PRIVATE_KEY");
  if (rawKey) {
    const hex = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    if (/^0x[0-9a-fA-F]{64}$/.test(hex)) privateKey = hex as Hex;
    else problems.push("AGENT_PRIVATE_KEY must be a 32-byte hex private key");
  }

  // A wallet alone is never enough to go live: DRY_RUN=false must be said out loud.
  const dryRun = bool("DRY_RUN", true) || !privateKey;

  const builderCode = optional("BUILDER_CODE");
  if (builderCode && !/^bc_[a-z0-9]+$/i.test(builderCode)) problems.push("BUILDER_CODE must look like bc_xxxxxxxx");
  // Going live without one would send unattributed transactions, and the agent must never pick a code on its own.
  if (!dryRun && !builderCode) {
    problems.push("BUILDER_CODE is required in live mode: register the project at https://www.base.dev and copy its Builder Code here");
  }

  const providerRaw = str("LLM_PROVIDER", "auto").toLowerCase();
  const apiKey = optional("LLM_API_KEY");
  const x402Url = optional("LLM_X402_URL");
  let provider: LlmProvider = "rules";
  if (providerRaw === "x402" || providerRaw === "openai" || providerRaw === "rules") provider = providerRaw;
  else if (providerRaw === "auto") provider = !dryRun && x402Url ? "x402" : apiKey ? "openai" : "rules";
  else problems.push(`LLM_PROVIDER must be auto, x402, openai or rules, got "${providerRaw}"`);
  if (provider === "openai" && !apiKey) problems.push("LLM_PROVIDER=openai needs LLM_API_KEY");
  if (provider === "x402" && !x402Url) problems.push("LLM_PROVIDER=x402 needs LLM_X402_URL");

  let clockOverride: Date | null = null;
  const rawClock = optional("CLOCK_OVERRIDE");
  if (rawClock) {
    const parsed = new Date(rawClock);
    if (Number.isNaN(parsed.getTime())) problems.push("CLOCK_OVERRIDE must be an ISO date-time, e.g. 2026-12-12T03:00:00Z");
    else if (!dryRun) problems.push("CLOCK_OVERRIDE is only allowed in dry-run (DRY_RUN=true)");
    else clockOverride = parsed;
  }

  const dataDir = resolve(str("DATA_DIR", "data"));
  const limits: Limits = {
    maxTradeUsd: num("MAX_TRADE_USD", 3, { min: 0 }),
    minTradeUsd: num("MIN_TRADE_USD", 1, { min: 0 }),
    maxDailyUsd: num("MAX_DAILY_USD", 10, { min: 0 }),
    maxOpenExposureUsd: num("MAX_OPEN_EXPOSURE_USD", 6, { min: 0 }),
    maxSlippageBps: int("MAX_SLIPPAGE_BPS", 100, { min: 0, max: 5000 }),
    maxX402DailyUsd: num("MAX_X402_DAILY_USD", 3, { min: 0 }),
    maxX402PerRequestUsd: num("MAX_X402_PER_REQUEST_USD", 0.05, { min: 0 }),
    minConfidence: num("MIN_CONFIDENCE", 0.7, { min: 0, max: 1 }),
    stopLossPct: num("STOP_LOSS_PCT", 3, { min: 0.1, max: 50 }),
    takeProfitPct: num("TAKE_PROFIT_PCT", 4, { min: 0.1, max: 100 }),
    maxHoldHours: num("MAX_HOLD_HOURS", 10, { min: 0.1, max: 168 }),
    maxChasePct: num("MAX_CHASE_PCT", 1.5, { min: 0, max: 50 }),
    maxPriceImpactPct: num("MAX_PRICE_IMPACT_PCT", 0.75, { min: 0.01, max: 20 }),
    maxSpreadBps: int("MAX_SPREAD_BPS", 150, { min: 1, max: 5000 }),
    dailyLossLimitUsd: num("DAILY_LOSS_LIMIT_USD", 5, { min: 0 }),
    maxPositions: int("MAX_POSITIONS", 2, { min: 0, max: 16 }),
    navMaxStaleHours: num("NAV_MAX_STALE_HOURS", 96, { min: 1, max: 400 }),
    closeBeforeOpenMinutes: num("CLOSE_BEFORE_OPEN_MINUTES", 0, { min: 0, max: 600 }),
  };
  if (limits.minTradeUsd > limits.maxTradeUsd) problems.push("MIN_TRADE_USD cannot be larger than MAX_TRADE_USD");

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    network: "mainnet",
    rpcUrl: str("BASE_RPC_URL", "https://mainnet.base.org"),
    privateKey,
    dryRun,
    builderCode,
    killSwitchEnv: bool("KILL_SWITCH", false),
    dataDir,
    dbFile: resolve(str("DATABASE_FILE", path.join(dataDir, "afterhours.db"))),
    snapshotDir: resolve(str("SNAPSHOT_DIR", "apps/web/public/data")),
    replayFile: optional("REPLAY_FILE") ? resolve(optional("REPLAY_FILE") as string) : null,
    clockOverride,
    dryRunWalletUsd: num("DRY_RUN_WALLET_USDC", 25, { min: 0 }),
    llm: {
      provider,
      apiKey,
      baseUrl: str("LLM_BASE_URL", "https://api.z.ai/api/paas/v4").replace(/\/+$/, ""),
      model: str("LLM_MODEL", "glm-4.5-flash"),
      x402Url,
      x402Model: optional("LLM_X402_MODEL"),
    },
    limits,
    loop: {
      pollSeconds: int("POLL_SECONDS", 600, { min: 30, max: 86_400 }),
      newsPollMinutes: int("NEWS_POLL_MINUTES", 20, { min: 1, max: 1_440 }),
      earningsPollMinutes: int("EARNINGS_POLL_MINUTES", 60, { min: 5, max: 1_440 }),
      refPricePollMinutes: int("REF_PRICE_POLL_MINUTES", 60, { min: 5, max: 1_440 }),
      maxItemAgeMinutes: int("MAX_ITEM_AGE_MINUTES", 180, { min: 1, max: 10_080 }),
    },
    publish: {
      mode: str("PUBLISH_MODE", "none") === "git" ? "git" : "none",
      branch: str("PUBLISH_BRANCH", "gh-pages"),
      minIntervalSeconds: int("PUBLISH_MIN_INTERVAL_SECONDS", 60, { min: 0, max: 3_600 }),
    },
  };
}
