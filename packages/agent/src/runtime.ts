import fs from "node:fs";
import path from "node:path";
import { builderDataSuffix, createClients, fetchBuilderCode, type Clients } from "@afterhours/chain";
import { deriveState, Store } from "@afterhours/db";
import { createPaidFetcher } from "@afterhours/x402";
import { createOpenAiAnalyzer, createX402Analyzer, type Analyzer } from "./analyzer.ts";
import type { Config } from "./config.ts";
import { createReplayGetter } from "./replay.ts";
import type { Getter } from "./sources.ts";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export interface Runtime {
  config: Config;
  store: Store;
  clients: Clients;
  getter: Getter | null;
  analyzer: Analyzer | null;
  walletAddress: string | null;
  builderCode: string | null;
  dataSuffix: Hex | null;
  llmName: string;
  isKilled: () => boolean;
  killFile: string;
}

/**
 * Wires everything together from the config. In dry-run no signing client is ever
 * created, so nothing in the process is able to move funds.
 */
export async function createRuntime(config: Config, options: { store?: Store } = {}): Promise<Runtime> {
  const store = options.store ?? new Store(config.dbFile);
  const killFile = path.join(config.dataDir, "KILL");

  // The address is public information and safe to derive in any mode.
  const walletAddress = config.privateKey ? privateKeyToAccount(config.privateKey).address : null;

  let builderCode: string | null = null;
  if (walletAddress && (config.builderCode ?? store.setting<string>("builderCode"))) {
    builderCode = config.builderCode ?? store.setting<string>("builderCode");
  }

  let dataSuffix: Hex | null = null;
  let clients: Clients = createClients({ rpcUrl: config.rpcUrl });
  let getter: Getter | null = null;

  if (!config.dryRun && config.privateKey) {
    // Two independent network calls: failing fast here is better than trading without attribution.
    builderCode ??= await fetchBuilderCode(walletAddress!);
    store.setSetting("builderCode", builderCode);
    dataSuffix = builderDataSuffix(builderCode);
    clients = createClients({ rpcUrl: config.rpcUrl, privateKey: config.privateKey, dataSuffix });
    if (!clients.walletClient) throw new Error("wallet client could not be created");
    // Every payment is written to the log before the next request, so the log is the budget counter.
    const budgetLeftUsd = () => Math.max(0, config.limits.maxX402DailyUsd - deriveState(store.list()).x402Last24hUsd);
    getter = createPaidFetcher({
      walletClient: clients.walletClient,
      publicClient: clients.publicClient,
      maxPerRequestUnits: BigInt(Math.round(config.limits.maxX402PerRequestUsd * 1e6)),
      remainingBudgetUnits: () => BigInt(Math.round(budgetLeftUsd() * 1e6)),
    });
  } else if (config.replayFile) {
    getter = createReplayGetter(config.replayFile, () => config.clockOverride ?? new Date());
  }

  let analyzer: Analyzer | null = null;
  let llmName = "rules (no model)";
  if (config.llm.provider === "openai" && config.llm.apiKey) {
    analyzer = createOpenAiAnalyzer({ baseUrl: config.llm.baseUrl, apiKey: config.llm.apiKey, model: config.llm.model });
    llmName = `${config.llm.model} (${new URL(config.llm.baseUrl).host})`;
  } else if (config.llm.provider === "x402" && config.llm.x402Url && getter) {
    analyzer = createX402Analyzer({ url: config.llm.x402Url, model: config.llm.x402Model, get: getter });
    llmName = `${config.llm.x402Model ?? "model"} paid per call with x402`;
  }

  return {
    config,
    store,
    clients,
    getter,
    analyzer,
    walletAddress,
    builderCode,
    dataSuffix,
    llmName,
    isKilled: () => config.killSwitchEnv || fs.existsSync(killFile),
    killFile,
  };
}
