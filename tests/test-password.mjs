import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { derivePasswordBits } from "../lib/password.mjs";

const password = "ParIMBA deterministic auth test";
const salt = Uint8Array.from({ length: 16 }, (_, index) => index);
const expected = pbkdf2Sync(password, salt, 120_000, 32, "sha256");
const actual = await derivePasswordBits(password, salt, 120_000);

assert.deepEqual(Buffer.from(actual), expected, "PBKDF2-SHA256 must preserve the existing 120,000-iteration hash format");
assert.notDeepEqual(
  Buffer.from(await derivePasswordBits("wrong password", salt, 120_000)),
  expected,
  "A different password must derive a different key",
);

console.log("PASS PBKDF2-SHA256 120,000 iterations; existing credential format remains compatible.");
