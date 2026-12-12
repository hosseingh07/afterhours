import assert from "node:assert/strict";
import test from "node:test";
import { spotPriceFromSqrtPrice, quotePrice } from "../src/market.ts";
import { UNIVERSE, USDC } from "../src/constants.ts";
import { normalizePrivateKey, createClients } from "../src/client.ts";

test("spot price is in USDC per token whichever side of the pool the stock is on", () => {
  const mark = 125.5;
  // token0 = USDC, token1 = stock: raw = stock-per-USDC × 100
  const sqrt = BigInt(Math.floor(Math.sqrt(100 / mark) * 2 ** 96));
  assert.ok(Math.abs(spotPriceFromSqrtPrice(sqrt, false) - mark) < 1e-6);
  // token0 = stock, token1 = USDC: raw = USDC-per-stock / 100
  const sqrt2 = BigInt(Math.floor(Math.sqrt(mark / 100) * 2 ** 96));
  assert.ok(Math.abs(spotPriceFromSqrtPrice(sqrt2, true) - mark) < 1e-6);
});

test("quotePrice refuses to divide by zero", () => {
  assert.ok(Number.isNaN(quotePrice(0n, 1_000_000n)));
  assert.ok(Number.isNaN(quotePrice(100_000_000n, 0n)));
  assert.equal(quotePrice(100_000_000n, 250_000_000n), 250); // 1 token (8 decimals) for 250 USDC (6 decimals)
  assert.equal(quotePrice(10_000_000n, 250_000n), 2.5); // 0.1 token for $0.25
});

test("the pinned universe is consistent", () => {
  assert.equal(UNIVERSE.length, 4);
  for (const stock of UNIVERSE) {
    assert.match(stock.address, /^0x[bB]2000/);
    assert.notEqual(stock.address.toLowerCase(), USDC.toLowerCase());
    assert.notEqual(stock.address.toLowerCase(), stock.navFeed.toLowerCase());
    assert.equal(stock.poolFee, 3000);
  }
  assert.deepEqual(
    UNIVERSE.map((s) => s.ticker),
    ["NVDAc", "AAPLc", "METAc", "GOOGLc"],
  );
});

test("private keys are normalised, validated, and never inferred", () => {
  assert.equal(normalizePrivateKey(""), null);
  assert.equal(normalizePrivateKey(undefined), null);
  assert.equal(normalizePrivateKey("  "), null);
  const key = "11".repeat(32);
  assert.equal(normalizePrivateKey(key), `0x${key}`);
  assert.equal(normalizePrivateKey(`0x${key}`), `0x${key}`);
  assert.throws(() => normalizePrivateKey("1234"), /32-byte hex/);
  assert.throws(() => normalizePrivateKey("0xzz".padEnd(66, "a")), /32-byte hex/);
});

test("createClients never builds a signing client without a key", () => {
  const clients = createClients({ rpcUrl: "http://127.0.0.1:1" });
  assert.equal(clients.walletClient, null);
  assert.equal(clients.account, null);
  assert.equal(clients.address, null);
  assert.ok(clients.publicClient);
});
