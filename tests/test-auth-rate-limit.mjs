import assert from "node:assert/strict";
import { enforceLoginRateLimit } from "../lib/auth-rate-limit.mjs";

const calls = [];
const allow = { async limit(input) { calls.push(input); return { success: true }; } };
assert.deepEqual(
  await enforceLoginRateLimit({ limiter: allow, clientIp: "203.0.113.10", production: true }),
  { ok: true },
);
assert.deepEqual(calls, [{ key: "203.0.113.10" }], "Only the Cloudflare-provided client IP is used as the limiter key");

const deny = { async limit() { return { success: false }; } };
assert.deepEqual(
  await enforceLoginRateLimit({ limiter: deny, clientIp: "203.0.113.10", production: true }),
  { ok: false, status: 429, message: "Слишком много попыток входа. Подождите минуту и попробуйте снова." },
);

const broken = { async limit() { throw new Error("internal binding details"); } };
const unavailable = await enforceLoginRateLimit({ limiter: broken, clientIp: "203.0.113.10", production: true });
assert.equal(unavailable.ok, false);
assert.equal(unavailable.status, 503);
assert(!JSON.stringify(unavailable).includes("internal binding details"));

assert.deepEqual(
  await enforceLoginRateLimit({ limiter: undefined, clientIp: "127.0.0.1", production: false }),
  { ok: true, skipped: true },
);
assert.deepEqual(
  await enforceLoginRateLimit({ limiter: undefined, clientIp: "203.0.113.10", production: true }),
  { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." },
);
assert.deepEqual(
  await enforceLoginRateLimit({ limiter: allow, clientIp: null, production: true }),
  { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." },
);
console.log("PASS login abuse guard: per-IP key, 429 response, production fail-closed, local dev bypass and sanitized binding errors");
