import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { encodeFunctionData, parseTransaction, toFunctionSelector } from "viem";
import { erc20Abi, quoterV2Abi, swapRouter02Abi, uniswapV3FactoryAbi, uniswapV3PoolAbi } from "../src/abi.ts";
import { builderDataSuffix } from "../src/builderCode.ts";
import { createClients } from "../src/client.ts";
import { UNISWAP_V3, USDC } from "../src/constants.ts";

/** A throwaway key for offline signing. It has never been funded and never will be. */
const TEST_KEY = `0x${"01".repeat(32)}`;

test("the calldata we send matches the functions the deployed contracts expose", () => {
  // Checked against the router's own bytecode on Base (its dispatcher holds 0x04e45aaf, not
  // the older v3 SwapRouter signature 0x414bf389) and the 4byte signature database.
  const selector = (name: string, abi: readonly unknown[]) =>
    toFunctionSelector(abi.find((item) => (item as { name?: string }).name === name) as never);
  assert.equal(selector("exactInputSingle", swapRouter02Abi), "0x04e45aaf");
  assert.equal(selector("approve", erc20Abi), "0x095ea7b3");
  // Reads that worked on-chain; pinned so a future edit cannot silently change them.
  assert.equal(selector("getPool", uniswapV3FactoryAbi), "0x1698ee82");
  assert.equal(selector("slot0", uniswapV3PoolAbi), "0x3850c7bd");
  assert.equal(selector("factory", swapRouter02Abi), "0xc45a0155");
  // The swap calldata is a 7-field struct encoded in place (32 bytes each): there is no deadline word.
  const addr = (hex: string) => hex as `0x${string}`;
  const encoded = encodeFunctionData({
    abi: swapRouter02Abi,
    functionName: "exactInputSingle",
    args: [{ tokenIn: USDC, tokenOut: addr(`0x${"11".repeat(20)}`), fee: 3000, recipient: addr(`0x${"22".repeat(20)}`), amountIn: 1n, amountOutMinimum: 1n, sqrtPriceLimitX96: 0n }],
  });
  assert.equal(encoded.slice(0, 10), "0x04e45aaf");
  assert.equal((encoded.length - 10) / 2, 32 * 7);
  assert.ok(quoterV2Abi.some((item) => (item as { name?: string }).name === "quoteExactInputSingle"));
});

test("the Builder Code suffix is appended to the calldata of a sent transaction", async () => {
  const suffix = builderDataSuffix("bc_testcode");
  const sent: `0x${string}`[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const incoming = JSON.parse(body) as { id: number; method: string; params: unknown[] } | { id: number; method: string; params: unknown[] }[];
      const messages = Array.isArray(incoming) ? incoming : [incoming];
      const replies = messages.map((msg) => {
        let result: unknown = "0x1";
        switch (msg.method) {
          case "eth_chainId":
            result = "0x2105"; // Base
            break;
          case "eth_getTransactionCount":
            result = "0x0";
            break;
          case "eth_estimateGas":
            result = "0x10000";
            break;
          case "eth_feeHistory":
            result = { oldestBlock: "0x1", baseFeePerGas: ["0x5", "0x5"], gasUsedRatio: [0.5], reward: [["0x1"]] };
            break;
          case "eth_sendRawTransaction":
            sent.push(msg.params[0] as `0x${string}`);
            result = `0x${"ab".repeat(32)}`;
            break;
        }
        return { jsonrpc: "2.0", id: msg.id, result };
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(Array.isArray(incoming) ? replies : replies[0]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const clients = createClients({ rpcUrl: `http://127.0.0.1:${port}`, privateKey: TEST_KEY, dataSuffix: suffix });
    assert.equal(clients.dataSuffix, suffix);
    await clients.walletClient!.writeContract({
      address: USDC,
      abi: erc20Abi,
      functionName: "approve",
      args: [UNISWAP_V3.swapRouter02, 1_000_000n],
    });
    assert.equal(sent.length, 1);
    const tx = parseTransaction(sent[0]!);
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [UNISWAP_V3.swapRouter02, 1_000_000n] });
    assert.equal(tx.data, approve + suffix.slice(2).replace(/^0x/, ""), "suffix must follow the approve calldata");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("without a Builder Code no suffix is added and dry-run has no signing client at all", async () => {
  const clients = createClients({ rpcUrl: "http://127.0.0.1:1" });
  assert.equal(clients.dataSuffix, null);
  assert.equal(clients.walletClient, null);
  assert.equal(clients.address, null);
});
