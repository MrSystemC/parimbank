/**
 * Approximate edge rate-limit guard for password login.
 *
 * The Workers Rate Limiting binding is intentionally used only as an abuse
 * throttle, not as an exact account lockout: its counters are per Cloudflare
 * location and may briefly exceed the configured threshold.
 */
export async function enforceLoginRateLimit({ limiter, clientIp, production }) {
  if (!limiter || typeof limiter.limit !== "function") {
    return production
      ? { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." }
      : { ok: true, skipped: true };
  }

  if (typeof clientIp !== "string" || !clientIp.trim()) {
    return production
      ? { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." }
      : { ok: true, skipped: true };
  }

  try {
    const result = await limiter.limit({ key: clientIp });
    if (result?.success === true) return { ok: true };
    if (result?.success === false) {
      return { ok: false, status: 429, message: "Слишком много попыток входа. Подождите минуту и попробуйте снова." };
    }
  } catch {
    // Fail closed in production: do not run an expensive password derivation
    // when the configured abuse-control service is unavailable.
  }

  return production
    ? { ok: false, status: 503, message: "Авторизация временно недоступна. Попробуйте позже." }
    : { ok: true, skipped: true };
}
