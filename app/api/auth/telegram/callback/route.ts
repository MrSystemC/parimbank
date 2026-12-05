import { finishTelegramLogin } from '@/lib/telegram-login';
import { AuthError } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    return await finishTelegramLogin(request);
  } catch (error) {
    const url = new URL('/login', request.url);
    url.searchParams.set('telegram', error instanceof AuthError && error.status === 503 ? 'setup' : 'failed');
    return Response.redirect(url.toString(), 303);
  }
}
