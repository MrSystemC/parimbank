/**
 * Approximate edge rate-limit guard for public authentication endpoints.
 *
 * The Workers Rate Limiting binding is an abuse throttle, not an exact account
 * lockout: counters are per Cloudflare location and may briefly exceed limits.
 * All public auth routes use the same client-IP key so they share one budget.
 */
/** @typedef {{ok:true, skipped?:boolean} | {ok:false, status:429|503, message:string}} RateLimitResult */

/** @param {{limiter?: {limit(input:{key:string}):Promise<{success:boolean}>}, clientIp?:string|null, production:boolean}} input
 * @returns {Promise<RateLimitResult>}
 */
export async function enforceAuthRateLimit({ limiter, clientIp, production }) {
  const unavailable = () => production
    ? { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." }
    : { ok: true, skipped: true };

  if (!limiter || typeof limiter.limit !== "function") return unavailable();
  if (typeof clientIp !== "string" || !clientIp.trim()) return unavailable();

  try {
    const result = await limiter.limit({ key: clientIp });
    if (result?.success === true) return { ok: true };
    if (result?.success === false) {
      return { ok: false, status: 429, message: "Слишком много попыток. Подождите минуту и попробуйте снова." };
    }
  } catch {
    // Fail closed in production: do not run expensive password derivation
    // when the configured abuse-control service is unavailable.
  }
  return unavailable();
}

/** Backwards-compatible login-specific message; the same IP bucket is shared. */
/** @param {{limiter?: {limit(input:{key:string}):Promise<{success:boolean}>}, clientIp?:string|null, production:boolean}} input
 * @returns {Promise<RateLimitResult>}
 */
export async function enforceLoginRateLimit(input) {
  const result = await enforceAuthRateLimit(input);
  if (!result.ok && result.status === 429) {
    return { ...result, message: "Слишком много попыток входа. Подождите минуту и попробуйте снова." };
  }
  return result;
}
