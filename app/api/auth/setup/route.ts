import { env } from "cloudflare:workers";
import { setupOwner } from "@/lib/auth";
import { enforceAuthRateLimit } from "@/lib/auth-rate-limit.mjs";
import { verifySetupToken } from "@/lib/setup-token.mjs";
import { authErrorResponse, requestBody, setupRequired } from "../helpers";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    if (!(await setupRequired())) {
      return Response.json({ error: "Первичная настройка уже выполнена. Войдите в аккаунт владельца." }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    const limiter = (env as typeof env & { AUTH_LOGIN_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> } }).AUTH_LOGIN_LIMITER;
    const gate = await enforceAuthRateLimit({
      limiter,
      clientIp: request.headers.get("cf-connecting-ip"),
      production: import.meta.env.PROD,
    });
    if (!gate.ok) return Response.json({ error: gate.message }, { status: gate.status, headers: { "Cache-Control": "no-store" } });

    const expected = (env as typeof env & { APP_SETUP_TOKEN?: string }).APP_SETUP_TOKEN;
    if (typeof expected !== "string" || expected.length < 32 || expected.length > 256 || /[^A-Za-z0-9_-]/.test(expected)) {
      return Response.json({ error: "Первичная настройка не подготовлена оператором. Обратитесь к владельцу инфраструктуры." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (!(await verifySetupToken(request.headers.get("x-parimbank-setup-token"), expected))) {
      return Response.json({ error: "Неверный или отсутствующий код первичной настройки." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    const body = await requestBody(request);
    const user = await setupOwner({ username: body.username, password: body.password, name: body.name });
    return Response.json({ ok: true, user }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return authErrorResponse(error);
  }
}
