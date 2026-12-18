import assert from "node:assert/strict";
import { verifySetupToken } from "../lib/setup-token.mjs";

const valid = "a".repeat(64);
assert.equal(await verifySetupToken(valid, valid), true);
assert.equal(await verifySetupToken("b".repeat(64), valid), false);
assert.equal(await verifySetupToken("", valid), false);
assert.equal(await verifySetupToken(valid, ""), false);
assert.equal(await verifySetupToken(valid, undefined), false);
assert.equal(await verifySetupToken("short", valid), false);
assert.equal(await verifySetupToken(valid, "short"), false);
assert.equal(await verifySetupToken("a".repeat(257), valid), false);
assert.equal(await verifySetupToken("a".repeat(63)+"!", valid), false);
assert.equal(await verifySetupToken(valid, "a".repeat(63)+"!"), false);
console.log("PASS initial owner setup requires a strong URL-safe operator secret and rejects missing, malformed or incorrect tokens.");
