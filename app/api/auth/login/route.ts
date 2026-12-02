import { env } from "cloudflare:workers";
import { login } from "@/lib/auth";
import { enforceLoginRateLimit } from "@/lib/auth-rate-limit.mjs";
import { authErrorResponse, requestBody } from "../helpers";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const limiter = (env as typeof env & { AUTH_LOGIN_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> } }).AUTH_LOGIN_LIMITER;
    const gate = await enforceLoginRateLimit({
      limiter,
      clientIp: request.headers.get("cf-connecting-ip"),
      production: import.meta.env.PROD,
    });
    if (!gate.ok) {
      return Response.json({ error: gate.message }, { status: gate.status, headers: { "Cache-Control": "no-store" } });
    }
    const body = await requestBody(request);
    const user = await login(body.username, body.password);
    return Response.json({ ok: true, user }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return authErrorResponse(error);
  }
}
