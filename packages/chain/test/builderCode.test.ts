import assert from "node:assert/strict";
import test from "node:test";
import { builderDataSuffix, looksLikeBuilderCode } from "../src/builderCode.ts";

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
