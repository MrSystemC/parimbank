import { env } from 'cloudflare:workers';
import { beginTelegramLogin } from '@/lib/telegram-login';
import { enforceLoginRateLimit } from '@/lib/auth-rate-limit.mjs';
import { AuthError } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const limiter = (env as typeof env & { AUTH_LOGIN_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> } }).AUTH_LOGIN_LIMITER;
    const gate = await enforceLoginRateLimit({ limiter, clientIp: request.headers.get('cf-connecting-ip'), production: import.meta.env.PROD });
    if (!gate.ok) throw new AuthError(gate.message || 'Слишком много попыток входа. Попробуйте позже.', gate.status);
    return await beginTelegramLogin(request);
  } catch (error) {
    const url = new URL('/login', request.url);
    url.searchParams.set('telegram', error instanceof AuthError && error.status === 503 ? 'setup' : 'failed');
    return new Response(null,{status:303,headers:{Location:url.toString(),'Cache-Control':'no-store','Set-Cookie':'parimbank_telegram_state=; Path=/api/auth/telegram/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax'}});
  }
}
