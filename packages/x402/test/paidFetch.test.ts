import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createWalletClient, http as viemHttp } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import type { ChainPublicClient, ChainWalletClient } from "@afterhours/chain";
import { USDC, WETH } from "@afterhours/chain";
import { BuilderCodeFacilitatorExtension, parseBuilderCodeSuffixFromCalldata } from "@x402/extensions/builder-code";
import { BASE_NETWORK, BudgetExceededError, UnsupportedPaymentError, createPaidFetcher, probePaymentTerms } from "../src/index.ts";

const PAY_TO = `0x${"11".repeat(20)}`;
const TX = `0x${"ab".repeat(32)}`;

interface Harness {
  url: string;
  requests: http.IncomingHttpHeaders[];
  close: () => Promise<void>;
}

/** A resource server that speaks x402 v2: 402 with requirements, then 200 once a signature arrives. */
function startServer(options: { amount: string; network?: string; scheme?: string; asset?: string; settle?: boolean }): Promise<Harness> {
  const requests: http.IncomingHttpHeaders[] = [];
  const requirements = {
    x402Version: 2,
    error: "Payment required",
    resource: { url: "https://svc.test/data", description: "Fake paid resource", mimeType: "application/json", serviceName: "Fake" },
    accepts: [
      {
        scheme: options.scheme ?? "exact",
        network: options.network ?? BASE_NETWORK,
        asset: options.asset ?? USDC,
        amount: options.amount,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  const server = http.createServer((req, res) => {
    requests.push(req.headers);
    if (!req.headers["payment-signature"]) {
      res.writeHead(402, { "content-type": "application/json", "payment-required": Buffer.from(JSON.stringify(requirements)).toString("base64") });
      res.end(JSON.stringify(requirements));
      return;
    }
    const settle = { success: options.settle ?? true, transaction: TX, network: BASE_NETWORK, amount: options.amount };
    res.writeHead(200, { "content-type": "application/json", "payment-response": Buffer.from(JSON.stringify(settle)).toString("base64") });
    res.end(JSON.stringify({ data: "paid" }));
  });
  return new Promise<Harness>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${port}/data`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** A throwaway key for offline signing. It has never been funded and never will be. */
const TEST_KEY = `0x${"01".repeat(32)}`;

function signer(): { walletClient: ChainWalletClient; publicClient: ChainPublicClient } {
  const account = privateKeyToAccount(TEST_KEY as `0x${string}`);
  const deadRpc = viemHttp("http://127.0.0.1:1");
  const walletClient = createWalletClient({ account, chain: base, transport: deadRpc }) as unknown as ChainWalletClient;
  const publicClient = {
    readContract: async (args: { functionName: string }) => {
      switch (args.functionName) {
        case "name":
          return "USD Coin";
        case "version":
          return "2";
        case "decimals":
          return 6;
        default:
          throw new Error(`unexpected read: ${args.functionName}`);
      }
    },
  } as unknown as ChainPublicClient;
  return { walletClient, publicClient };
}

test("a 402 is paid, retried with a signature, and the settlement is reported", async () => {
  const server = await startServer({ amount: "10000" });
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 50_000n });
    const { response, payment } = await fetchPay(server.url);
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { data: string }).data, "paid");
    assert.equal(payment?.txHash, TX);
    assert.equal(payment?.amountUsdc, 0.01);
    assert.equal(payment?.amountUnits, "10000");
    assert.equal(payment?.network, BASE_NETWORK);
    assert.equal(server.requests.length, 2);
    assert.equal(typeof server.requests[1]!["payment-signature"], "string");
  } finally {
    await server.close();
  }
});

test("the Builder Code rides in every payment payload and reaches the settlement suffix", async () => {
  const server = await startServer({ amount: "10000" });
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 50_000n, builderCode: "bc_testcode" });
    await fetchPay(server.url);
    const wire = JSON.parse(Buffer.from(String(server.requests[1]!["payment-signature"]), "base64").toString("utf8")) as {
      extensions?: Record<string, { info?: unknown }>;
    };
    assert.deepEqual(wire.extensions?.["builder-code"]?.info, { s: ["bc_testcode"] });

    // The facilitator signs and sends the settlement transaction, so the payload is the only road to its calldata.
    // The live facilitator runs this same extension: it stamps its own code ("w") on every payment today.
    const suffix = new BuilderCodeFacilitatorExtension({ builderCode: "cdp_facil1" }).buildDataSuffix({
      paymentPayload: wire as never,
      paymentRequirements: { extra: { name: "USD Coin", version: "2" } } as never,
    })!;
    assert.ok(suffix.endsWith("80218021802180218021802180218021"), suffix);
    assert.deepEqual(parseBuilderCodeSuffixFromCalldata(`0xe3ee160e${"00".repeat(64)}${suffix}`), { w: "cdp_facil1", s: ["bc_testcode"] });
  } finally {
    await server.close();
  }

  // Without a configured code nothing is claimed.
  const plain = await startServer({ amount: "10000" });
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 50_000n });
    await fetchPay(plain.url);
    const wire = JSON.parse(Buffer.from(String(plain.requests[1]!["payment-signature"]), "base64").toString("utf8")) as { extensions?: unknown };
    assert.equal(wire.extensions, undefined);
  } finally {
    await plain.close();
  }
});

test("nothing is signed when the price is above the per-request ceiling", async () => {
  const server = await startServer({ amount: "100000" }); // $0.10
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 1_000_000n });
    await assert.rejects(fetchPay(server.url), (error: unknown) => (error as { cause?: unknown }).cause instanceof BudgetExceededError);
    assert.equal(server.requests.length, 1, "the paid retry must never be sent");
  } finally {
    await server.close();
  }
});

test("the remaining daily budget gates the payment too", async () => {
  const server = await startServer({ amount: "10000" });
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 5_000n });
    await assert.rejects(fetchPay(server.url), (error: unknown) => (error as { cause?: unknown }).cause instanceof BudgetExceededError);
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

/** A refusal is our own error, or the SDK's wrapper around it. */
const refused = (error: unknown): boolean =>
  error instanceof UnsupportedPaymentError || (error as { cause?: unknown }).cause instanceof UnsupportedPaymentError;

test("other networks, assets and schemes are refused before anything is signed", async () => {
  for (const variant of [{ network: "eip155:1" }, { scheme: "upto" }, { asset: WETH }]) {
    const server = await startServer({ amount: "1000", ...variant });
    try {
      const { walletClient, publicClient } = signer();
      const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 50_000n });
      await assert.rejects(fetchPay(server.url), refused, JSON.stringify(variant));
      assert.equal(server.requests.length, 1, "the paid retry must never be sent");
    } finally {
      await server.close();
    }
  }
});

test("a response that was not settled is an error, not a success", async () => {
  const server = await startServer({ amount: "10000", settle: false });
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 50_000n });
    await assert.rejects(fetchPay(server.url), /not settled/);
  } finally {
    await server.close();
  }
});

test("a resource that does not ask for payment is returned as-is", async () => {
  const server = http.createServer((_req, res) => res.end("free"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { walletClient, publicClient } = signer();
    const fetchPay = createPaidFetcher({ walletClient, publicClient, maxPerRequestUnits: 50_000n, remainingBudgetUnits: () => 0n });
    const { response, payment } = await fetchPay(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    assert.equal(await response.text(), "free");
    assert.equal(payment, null);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("probePaymentTerms reads the price without paying", async () => {
  const server = await startServer({ amount: "20000" });
  try {
    const terms = await probePaymentTerms(server.url);
    assert.equal(terms?.amountUsdc, 0.02);
    assert.equal(terms?.scheme, "exact");
    assert.equal(terms?.network, BASE_NETWORK);
    assert.equal(terms?.description, "Fake paid resource");
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0]!["payment-signature"], undefined);
  } finally {
    await server.close();
  }
  assert.equal(await probePaymentTerms("http://127.0.0.1:1/never"), null);
});
