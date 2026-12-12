import fs from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { createClients, fetchBuilderCode, readNativeBalance, readUsdcBalance, verifyChain } from "@afterhours/chain";
import { deriveState } from "@afterhours/db";
import { probePaymentTerms } from "@afterhours/x402";
import { AGENT_VERSION, ConfigError, loadConfig, loadEnvFile, type Config } from "./config.ts";
import { MIN_ETH_FOR_GAS } from "./executor.ts";
import { publishSite, runLoop, runOnce } from "./loop.ts";
import { stopOtherLoop } from "./lock.ts";
import { createRuntime } from "./runtime.ts";
import { FD_EARNINGS_URL, FD_NEWS_URL, MASSIVE_NEWS_URL } from "./sources.ts";
import { marketClock, sessionLabel } from "./time.ts";

function parseArgs(args: string[]): { flags: Set<string>; values: Record<string, string> } {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      values[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (args[i + 1] && !args[i + 1]!.startsWith("--")) {
      values[arg.slice(2)] = args[++i]!;
    } else {
      flags.add(arg.slice(2));
    }
  }
  return { flags, values };
}

const HELP = `
AfterHours agent ${AGENT_VERSION}

  pnpm agent verify-chain        Check every pinned address against Base (read-only)
  pnpm agent wallet              Show the wallet address, Builder Code and balances
  pnpm agent terms               Show what each paid data source costs (no payment)
  pnpm agent once [options]      Run one cycle
      --force                     Fetch every source now, ignoring poll intervals
      --analyze-back <minutes>    Analyse items up to N minutes old, even if already seen
      --no-research               Prices and exit management only (no paid requests)
  pnpm agent loop                Run forever, one cycle every POLL_SECONDS
  pnpm agent stop                End a loop running in another terminal or in the background
  pnpm agent status              Positions, P&L, spend and counters
  pnpm agent kill | resume       Turn the kill switch on / off
  pnpm agent publish-site        Push the built site + data to the Pages branch

Settings live in .env (see .env.example). DRY_RUN defaults to true: nothing is
signed, sent or paid until DRY_RUN=false is set explicitly.
`;

const killFile = (config: Config): string => path.join(config.dataDir, "KILL");

function fail(message: string): never {
  console.error(message);
  process.exitCode = 1;
  process.exit();
}

async function main(): Promise<void> {
  const [command = "help", ...rest] = process.argv.slice(2);
  const { flags, values } = parseArgs(rest);
  loadEnvFile();

  if (command === "help" || command === "--help" || command === "-h") {
    console.log(HELP.trim());
    return;
  }

  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }

  switch (command) {
    case "verify-chain": {
      const { publicClient } = createClients({ rpcUrl: config.rpcUrl });
      const report = await verifyChain(publicClient, { probeUsd: 3 });
      for (const line of report.lines) console.log(`${line.ok ? "OK  " : "FAIL"} ${line.check.padEnd(18)} ${line.detail}`);
      console.log(report.ok ? "\nAll on-chain checks passed." : "\nSome on-chain checks FAILED. Do not trade.");
      if (!report.ok) process.exitCode = 1;
      return;
    }

    case "terms": {
      const stock = values.ticker ?? "NVDA";
      const rows: [string, string][] = [
        ["Massive news", MASSIVE_NEWS_URL(stock)],
        ["Massive close/after-hours", `https://agent.massive.com/v1/open-close/${stock}/2026-12-11`],
        ["Financial Datasets news", FD_NEWS_URL(stock)],
        ["Financial Datasets earnings", FD_EARNINGS_URL(stock)],
      ];
      for (const [label, url] of rows) {
        const terms = await probePaymentTerms(url);
        console.log(
          terms
            ? `${label.padEnd(28)} $${terms.amountUsdc.toFixed(3)} per request (${terms.scheme} on ${terms.network})`
            : `${label.padEnd(28)} no payment requested`,
        );
      }
      return;
    }

    case "wallet": {
      const runtime = await createRuntime(config);
      try {
        const address = runtime.walletAddress as Address | null;
        if (!address) {
          console.log("No wallet configured. Set AGENT_PRIVATE_KEY in .env (see .env.example).");
          return;
        }
        const builderCode = runtime.builderCode ?? (await fetchBuilderCode(address));
        const [usdc, native] = await Promise.all([
          readUsdcBalance(runtime.clients.publicClient, address),
          readNativeBalance(runtime.clients.publicClient, address),
        ]);
        console.log(`Wallet        ${address}`);
        console.log(`Builder Code  ${builderCode}`);
        console.log(`Mode          ${config.dryRun ? "dry-run (set DRY_RUN=false to go live)" : "LIVE on Base mainnet"}`);
        console.log(`USDC          $${usdc.usd.toFixed(6)}  trades + x402 research`);
        console.log(`ETH           ${native.eth.toFixed(6)}  gas (at least ${MIN_ETH_FOR_GAS} needed)`);
        console.log(`Limits        $${config.limits.maxTradeUsd} per trade, $${config.limits.maxOpenExposureUsd} open, ${config.limits.maxSlippageBps} bps slippage, $${config.limits.maxX402DailyUsd} x402 per 24h`);
      } finally {
        runtime.store.close();
      }
      return;
    }

    case "once": {
      const runtime = await createRuntime(config);
      try {
        const back = Number(values["analyze-back"]);
        await runOnce(runtime, {
          force: flags.has("force"),
          analyzeBackMinutes: Number.isFinite(back) && back > 0 ? back : undefined,
          research: flags.has("no-research") ? false : undefined,
        });
      } finally {
        runtime.store.close();
      }
      return;
    }

    case "loop": {
      const runtime = await createRuntime(config);
      try {
        await runLoop(runtime);
      } finally {
        runtime.store.close();
      }
      return;
    }

    case "status": {
      const runtime = await createRuntime(config);
      try {
        const state = deriveState(runtime.store.list());
        const clock = marketClock(config.clockOverride ?? undefined);
        console.log(`Mode          ${config.dryRun ? "dry-run" : "LIVE"}   Kill switch: ${runtime.isKilled() ? "ON" : "off"}`);
        console.log(`Wallet        ${runtime.walletAddress ?? "none"}   Builder Code: ${runtime.builderCode ?? "none"}`);
        console.log(`US market     ${sessionLabel(clock)} (${clock.nowEt})`);
        console.log(`Positions     ${state.positions.length} live, ${state.simulatedPositions.length} simulated`);
        for (const p of [...state.positions, ...state.simulatedPositions]) {
          console.log(`  ${p.simulated ? "[sim] " : "      "}${p.ticker.padEnd(8)} ${p.qty.toFixed(8)} @ $${p.avgPrice.toFixed(4)} = $${p.costUsd.toFixed(4)}`);
        }
        console.log(`P&L           realized $${state.realizedUsd.toFixed(4)} (simulated $${state.realizedSimUsd.toFixed(4)}), ${state.wins} wins / ${state.losses} losses`);
        console.log(`x402 spend    $${state.x402Last24hUsd.toFixed(4)} last 24h, $${state.x402TotalUsd.toFixed(4)} total over ${state.payments} payments`);
        console.log(`Traded        $${state.tradedLast24hUsd.toFixed(4)} last 24h`);
        console.log(`Events        decisions ${state.counts.decision}, trades ${state.counts.trade}, risk blocks ${state.counts.risk_block}, errors ${state.counts.error}, cycles ${state.counts.cycle}`);
      } finally {
        runtime.store.close();
      }
      return;
    }

    case "stop": {
      const { stopped, pid } = stopOtherLoop(path.join(config.dataDir, "agent.lock"));
      console.log(stopped ? `Stop signal sent to the running loop (pid ${pid}).` : "No agent loop is running.");
      return;
    }

    case "kill":
    case "resume": {
      fs.mkdirSync(config.dataDir, { recursive: true });
      if (command === "kill") {
        fs.writeFileSync(killFile(config), `${new Date().toISOString()}\n`);
        console.log("Kill switch ON: the agent will not pay, buy or sell until `pnpm agent resume`.");
      } else {
        fs.rmSync(killFile(config), { force: true });
        console.log("Kill switch OFF.");
      }
      return;
    }

    case "publish-site": {
      publishSite(config);
      return;
    }

    default:
      console.log(`Unknown command "${command}".\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
