import assert from "node:assert/strict";
import { enforceAuthRateLimit, enforceLoginRateLimit } from "../lib/auth-rate-limit.mjs";

const calls = [];
const allow = { async limit(input) { calls.push(input); return { success: true }; } };
assert.deepEqual(await enforceAuthRateLimit({ limiter: allow, clientIp: "203.0.113.10", production: true }), { ok: true });
assert.deepEqual(await enforceLoginRateLimit({ limiter: allow, clientIp: "203.0.113.10", production: true }), { ok: true });
assert.deepEqual(calls, [{ key: "203.0.113.10" }, { key: "203.0.113.10" }], "Login, registration and setup share the same IP bucket");

const deny = { async limit() { return { success: false }; } };
assert.deepEqual(
  await enforceAuthRateLimit({ limiter: deny, clientIp: "203.0.113.10", production: true }),
  { ok: false, status: 429, message: "Слишком много попыток. Подождите минуту и попробуйте снова." },
);
assert.deepEqual(
  await enforceLoginRateLimit({ limiter: deny, clientIp: "203.0.113.10", production: true }),
  { ok: false, status: 429, message: "Слишком много попыток входа. Подождите минуту и попробуйте снова." },
);

const broken = { async limit() { throw new Error("internal binding details"); } };
for (const guard of [enforceAuthRateLimit, enforceLoginRateLimit]) {
  const unavailable = await guard({ limiter: broken, clientIp: "203.0.113.10", production: true });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.status, 503);
  assert(!JSON.stringify(unavailable).includes("internal binding details"));
}
assert.deepEqual(await enforceAuthRateLimit({ limiter: undefined, clientIp: "127.0.0.1", production: false }), { ok: true, skipped: true });
assert.deepEqual(
  await enforceAuthRateLimit({ limiter: undefined, clientIp: "203.0.113.10", production: true }),
  { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." },
);
assert.deepEqual(
  await enforceAuthRateLimit({ limiter: allow, clientIp: null, production: true }),
  { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." },
);
console.log("PASS auth abuse guard: shared per-IP budget, 429 response, production fail-closed, local dev bypass and sanitized binding errors");
