import assert from "node:assert/strict";
import test from "node:test";
import { builderDataSuffix, fetchBuilderCode, looksLikeBuilderCode } from "../src/builderCode.ts";

test("Builder Code suffix matches the worked example in the Base docs", () => {
  // https://docs.base.org/base-chain/builder-codes: bc_b7k3p9da -> this exact suffix.
  const suffix = builderDataSuffix("bc_b7k3p9da");
  assert.equal(suffix, "0x62635f62376b33703964610b0080218021802180218021802180218021");
  // A different code must produce a different prefix and the same 8021 tail.
  const other = builderDataSuffix("bc_zzzzzzzz");
  assert.notEqual(other, suffix);
  assert.ok(other.endsWith("80218021802180218021802180218021"));
});

test("builderDataSuffix refuses anything that is not a Builder Code", () => {
  assert.throws(() => builderDataSuffix(""), /Not a Builder Code/);
  assert.throws(() => builderDataSuffix("hello world"), /Not a Builder Code/);
  assert.throws(() => builderDataSuffix("0xdeadbeef"), /Not a Builder Code/);
  assert.equal(looksLikeBuilderCode("bc_abc123"), true);
  assert.equal(looksLikeBuilderCode("BC_ABC123"), true);
  assert.equal(looksLikeBuilderCode("abc123"), false);
});

test("fetchBuilderCode posts the wallet and returns the code", async () => {
  let seenBody = "";
  let seenUrl = "";
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(url);
    seenBody = String(init?.body);
    return new Response(JSON.stringify({ builderCode: "bc_testcode", walletAddress: "0xabc" }), { status: 200 });
  }) as typeof fetch;
  const code = await fetchBuilderCode("0x1111111111111111111111111111111111111111", fakeFetch);
  assert.equal(code, "bc_testcode");
  assert.equal(seenUrl, "https://api.base.dev/v1/agents/builder-codes");
  assert.deepEqual(JSON.parse(seenBody), { walletAddress: "0x1111111111111111111111111111111111111111" });
});

test("fetchBuilderCode surfaces bad responses instead of inventing a code", async () => {
  const serverError = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(fetchBuilderCode("0x1111111111111111111111111111111111111111", serverError), /HTTP 500/);
  const wrongShape = (async () => new Response(JSON.stringify({ code: "x" }), { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(fetchBuilderCode("0x1111111111111111111111111111111111111111", wrongShape), /did not contain/);
});
