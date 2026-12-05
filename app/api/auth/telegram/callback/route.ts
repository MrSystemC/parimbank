import { finishTelegramLogin } from '@/lib/telegram-login';
import { AuthError } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    return await finishTelegramLogin(request);
  } catch (error) {
    const url = new URL('/login', request.url);
    url.searchParams.set('telegram', error instanceof AuthError && error.status === 503 ? 'setup' : 'failed');
    const response = Response.redirect(url.toString(), 303); response.headers.set('Cache-Control','no-store'); response.headers.append('Set-Cookie','parimbank_telegram_state=; Path=/api/auth/telegram/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax'); return response;
  }
}
