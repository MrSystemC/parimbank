import { env } from 'cloudflare:workers';
import { createAuthSession, AuthError } from './auth';

type RuntimeEnv = {
  DB?: D1Database;
  TELEGRAM_LOGIN_CLIENT_ID?: string;
  TELEGRAM_LOGIN_CLIENT_SECRET?: string;
  TELEGRAM_LOGIN_REDIRECT_URI?: string;
};
type Row = Record<string, unknown>;
type TelegramProfile = { id: string; username: string | null; firstName: string; lastName: string; photoUrl: string | null };
const STATE_TTL = 10 * 60_000;
const STATE_COOKIE = 'parimbank_telegram_state';
const LINK_TTL = 30 * 24 * 60 * 60_000;
const encoder = new TextEncoder();
let jwksCache: { expiresAt: number; keys: JsonWebKey[] } | null = null;

function runtime(): RuntimeEnv { return env as typeof env & RuntimeEnv; }
function database(): D1Database {
  const db = runtime().DB;
  if (!db) throw new AuthError('Хранилище ещё не подключено. Попробуйте позже.', 503);
  return db;
}
function base64Url(bytes: Uint8Array): string {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}
function randomToken(bytes = 32): string { return base64Url(crypto.getRandomValues(new Uint8Array(bytes))); }
async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}
async function hashHex(value: string): Promise<string> {
  return [...await sha256(value)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0,index).trim() !== name) continue;
    return part.slice(index+1).trim();
  }
  return null;
}
function sameSecret(a: string | null, b: string): boolean {
  if (!a) return false;
  const left=encoder.encode(a),right=encoder.encode(b);
  if(left.length!==right.length)return false;
  let diff=0;for(let i=0;i<left.length;i++)diff|=left[i]^right[i];
  return diff===0;
}
function clearStateCookie(): string {
  return `${STATE_COOKIE}=; Path=/api/auth/telegram/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}
function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  try {
    const url = new URL(value, 'https://local.invalid');
    if (url.origin !== 'https://local.invalid' || url.pathname.startsWith('/api/') || ['/login', '/register', '/setup'].includes(url.pathname)) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return '/'; }
}
function settings() {
  const value = runtime();
  const clientId = value.TELEGRAM_LOGIN_CLIENT_ID?.trim() || '';
  const clientSecret = value.TELEGRAM_LOGIN_CLIENT_SECRET || '';
  const redirectUri = value.TELEGRAM_LOGIN_REDIRECT_URI?.trim() || '';
  if (!/^\d{5,20}$/.test(clientId) || clientSecret.length < 16 || clientSecret.length > 512 || /[\r\n]/.test(clientSecret)) {
    throw new AuthError('Вход через Telegram ещё не настроен. Обратитесь к администрации.', 503);
  }
  let redirect: URL;
  try { redirect = new URL(redirectUri); } catch { throw new AuthError('Вход через Telegram временно недоступен.', 503); }
  if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.search || redirect.hash || redirect.pathname !== '/api/auth/telegram/callback') {
    throw new AuthError('Некорректная конфигурация входа Telegram.', 503);
  }
  return { clientId, clientSecret, redirectUri: redirect.toString() };
}

export async function beginTelegramLogin(request: Request): Promise<Response> {
  const db = database(), config = settings();
  const setup = await db.prepare('SELECT COUNT(*) AS n FROM auth_credentials').first<Row>();
  if (!Number(setup?.n || 0)) throw new AuthError('Сначала владелец должен завершить первичную настройку сайта.', 409);
  const state = randomToken(32), nonce = randomToken(32), verifier = randomToken(48);
  const challenge = base64Url(await sha256(verifier));
  const timestamp = Date.now(), returnTo = safeReturnTo(new URL(request.url).searchParams.get('return_to'));
  await db.batch([
    db.prepare('DELETE FROM telegram_login_states WHERE expires_at<=?').bind(timestamp),
    db.prepare('INSERT INTO telegram_login_states (state_hash,nonce,code_verifier,return_to,created_at,expires_at) VALUES (?,?,?,?,?,?)')
      .bind(await hashHex(state), nonce, verifier, returnTo, timestamp, timestamp + STATE_TTL),
  ]);
  const url = new URL('https://oauth.telegram.org/auth');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid profile');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return new Response(null, { status: 302, headers: { Location: url.toString(), 'Cache-Control': 'no-store', 'Set-Cookie': `${STATE_COOKIE}=${state}; Path=/api/auth/telegram/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax` } });
}

async function consumeState(state: string): Promise<Row> {
  if (state.length < 32 || state.length > 128 || !/^[A-Za-z0-9_-]+$/.test(state)) throw new AuthError('Ссылка входа недействительна или истекла.', 400);
  const row = await database().prepare('DELETE FROM telegram_login_states WHERE state_hash=? AND expires_at>? RETURNING nonce,code_verifier,return_to')
    .bind(await hashHex(state), Date.now()).first<Row>();
  if (!row) throw new AuthError('Ссылка входа недействительна или истекла. Начните вход заново.', 400);
  return row;
}

async function readJson(response: Response, label: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!response.ok || text.length > 64_000) throw new AuthError(`${label}: Telegram не подтвердил вход. Попробуйте ещё раз.`, 502);
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
    return value as Record<string, unknown>;
  } catch { throw new AuthError(`${label}: получен некорректный ответ Telegram.`, 502); }
}

async function exchangeCode(code: string, verifier: string, setStage: (stage: string) => void) {
  setStage('prepare-token-request');
  const config = settings();
  const authorization = `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    code_verifier: verifier,
  });

  setStage('fetch-token-endpoint');
  const response = await fetch('https://oauth.telegram.org/token', {
    method: 'POST',
    headers: {
      'Authorization': authorization,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body,
    // Workers only supports "follow" and "manual" unless the
    // fetch_redirect_error compatibility flag is enabled. Use manual and
    // reject every redirect explicitly so credentials/codes are never forwarded.
    redirect: 'manual',
  });

  if (response.status >= 300 && response.status < 400) {
    throw new AuthError('Telegram перенаправил запрос авторизации. Вход остановлен.', 502);
  }

  setStage('parse-token-response');
  const result = await readJson(response, 'Обмен кода');
  if (typeof result.id_token !== 'string' || result.id_token.length > 32_000) throw new AuthError('Telegram не вернул подтверждение личности.', 502);
  return result.id_token;
}

async function getJwks(): Promise<JsonWebKey[]> {
  if (jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const response = await fetch('https://oauth.telegram.org/.well-known/jwks.json', {
    headers: { Accept: 'application/json' },
    redirect: 'manual',
  });
  if (response.status >= 300 && response.status < 400) {
    throw new AuthError('Адрес проверки подписи Telegram перенаправил запрос. Вход остановлен.', 502);
  }
  const result = await readJson(response, 'Проверка подписи');
  if (!Array.isArray(result.keys) || result.keys.length > 20) throw new AuthError('Не удалось проверить подпись Telegram.', 502);
  const keys = result.keys.filter((key): key is JsonWebKey => !!key && typeof key === 'object' && (key as JsonWebKey).kty === 'RSA' && typeof (key as JsonWebKey & { kid?: string }).kid === 'string');
  if (!keys.length) throw new AuthError('Не удалось проверить подпись Telegram.', 502);
  jwksCache = { keys, expiresAt: Date.now() + 10 * 60_000 };
  return keys;
}

async function verifyIdToken(token: string, expectedNonce: string): Promise<TelegramProfile> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => !part || part.length > 32_000)) throw new AuthError('Telegram прислал некорректный токен.', 401);
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]))) as Record<string, unknown>;
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]))) as Record<string, unknown>;
  } catch { throw new AuthError('Telegram прислал некорректный токен.', 401); }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 200) throw new AuthError('Неподдерживаемая подпись Telegram.', 401);
  const key = (await getJwks()).find(item => (item as JsonWebKey & { kid?: string }).kid === header.kid);
  if (!key) { jwksCache = null; throw new AuthError('Не удалось подтвердить подпись Telegram. Повторите вход.', 401); }
  const publicKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signatureBytes = fromBase64Url(parts[2]);
  const signatureBuffer = new ArrayBuffer(signatureBytes.byteLength);
  new Uint8Array(signatureBuffer).set(signatureBytes);
  const signedBytes = encoder.encode(`${parts[0]}.${parts[1]}`);
  const signedBuffer = new ArrayBuffer(signedBytes.byteLength);
  new Uint8Array(signedBuffer).set(signedBytes);
  const signatureValid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, signatureBuffer, signedBuffer);
  const config = settings(), timestamp = Math.floor(Date.now() / 1000);
  const audience = claims.aud;
  const audienceValid = audience === config.clientId || (Array.isArray(audience) && audience.includes(config.clientId));
  if (!signatureValid || claims.iss !== 'https://oauth.telegram.org' || !audienceValid ||
      (claims.azp !== undefined && claims.azp !== config.clientId) ||
      typeof claims.exp !== 'number' || claims.exp <= timestamp ||
      typeof claims.iat !== 'number' || claims.iat > timestamp + 60 || claims.iat < timestamp - 10 * 60 ||
      claims.nonce !== expectedNonce) {
    throw new AuthError('Не удалось подтвердить авторизацию Telegram. Начните вход заново.', 401);
  }
  // OIDC "sub" is the issuer's subject identifier, not the Telegram numeric user ID.
  // Telegram returns the numeric Telegram ID separately in the "id" claim when
  // the profile scope is requested. Keep the OIDC subject as a required string,
  // but key Telegram account linking by the verified numeric "id" claim.
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) {
    throw new AuthError('Telegram вернул некорректный OIDC subject.', 401);
  }
  const rawTelegramId = claims.id;
  const id = typeof rawTelegramId === 'number' && Number.isSafeInteger(rawTelegramId) && rawTelegramId > 0
    ? String(rawTelegramId)
    : typeof rawTelegramId === 'string' ? rawTelegramId : '';
  if (!/^[1-9][0-9]{0,15}$/.test(id) || BigInt(id) > BigInt('4503599627370495')) {
    throw new AuthError('Telegram вернул некорректный Telegram ID.', 401);
  }
  const usernameRaw = typeof claims.preferred_username === 'string' ? claims.preferred_username.replace(/^@/, '').trim() : '';
  const username = /^[A-Za-z0-9_]{1,32}$/.test(usernameRaw) ? usernameRaw : null;
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 80) : '';
  const first = typeof claims.given_name === 'string' ? claims.given_name.trim().slice(0, 80) : name;
  const last = typeof claims.family_name === 'string' ? claims.family_name.trim().slice(0, 80) : '';
  const picture = typeof claims.picture === 'string' && claims.picture.startsWith('https://') && claims.picture.length <= 2048 ? claims.picture : null;
  return { id, username, firstName: first || username || 'Участник', lastName: last, photoUrl: picture };
}

async function resolveTelegramUser(profile: TelegramProfile): Promise<string> {
  const db = database(), timestamp = Date.now(), id = `user_${crypto.randomUUID()}`;
  const existing = await db.prepare('SELECT i.user_id,i.revoked_at,u.status,u.is_demo FROM telegram_auth_identities i JOIN users u ON u.id=i.user_id WHERE i.telegram_id=?')
    .bind(profile.id).first<Row>();
  if (existing) {
    if (existing.revoked_at) throw new AuthError('Вход через этот Telegram отключён администрацией. Используйте другой способ входа или обратитесь в поддержку.', 403);
    if (existing.status !== 'active' || existing.is_demo) throw new AuthError('Аккаунт ограничен. Вход через Telegram недоступен.', 403);
    const userId = String(existing.user_id);
    const mappedLink = await db.prepare('SELECT user_id FROM telegram_links WHERE telegram_id=?').bind(profile.id).first<Row>();
    if (mappedLink && String(mappedLink.user_id) !== userId) throw new AuthError('Эта учётная запись Telegram уже привязана к другому аккаунту.', 409);
    const otherLink = await db.prepare('SELECT telegram_id FROM telegram_links WHERE user_id=? AND telegram_id<>?').bind(userId, profile.id).first<Row>();
    if (otherLink) throw new AuthError('К аккаунту подключён другой Telegram. Войдите обычным способом и проверьте настройки привязки.', 409);
    await db.batch([
      db.prepare('UPDATE telegram_auth_identities SET username=?,first_name=?,last_name=?,photo_url=?,last_login_at=? WHERE telegram_id=? AND user_id=? AND revoked_at IS NULL')
        .bind(profile.username, profile.firstName, profile.lastName, profile.photoUrl, timestamp, profile.id, userId),
      db.prepare('UPDATE telegram_links SET username=?,expires_at=? WHERE telegram_id=? AND user_id=?')
        .bind(profile.username, timestamp + LINK_TTL, profile.id, userId),
      db.prepare('INSERT INTO telegram_links (id,user_id,telegram_id,username,linked_at,expires_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND status=\'active\') AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE user_id=?) AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE telegram_id=?)')
        .bind(crypto.randomUUID(), userId, profile.id, profile.username, timestamp, timestamp + LINK_TTL, userId, userId, profile.id),
    ]);
    return userId;
  }

  const legacy = await db.prepare('SELECT l.user_id,u.status,u.is_demo FROM telegram_links l JOIN users u ON u.id=l.user_id WHERE l.telegram_id=?')
    .bind(profile.id).first<Row>();
  const userId = legacy ? String(legacy.user_id) : id;
  if (legacy && (legacy.status !== 'active' || legacy.is_demo)) throw new AuthError('Аккаунт ограничен. Вход через Telegram недоступен.', 403);
  const display = [profile.firstName, profile.lastName].filter(Boolean).join(' ').slice(0, 80) || profile.username || 'Участник';
  await db.batch([
    db.prepare(`INSERT INTO users (id,name,balance,role,status,is_demo,created_at)
      SELECT ?,?,0,'user','active',0,? WHERE NOT EXISTS (SELECT 1 FROM telegram_auth_identities WHERE telegram_id=?)
      AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE telegram_id=?)`).bind(userId, display, timestamp, profile.id, profile.id),
    db.prepare(`INSERT INTO telegram_auth_identities (telegram_id,user_id,username,first_name,last_name,photo_url,created_at,last_login_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND status='active' AND is_demo=0)
      AND NOT EXISTS (SELECT 1 FROM telegram_auth_identities WHERE telegram_id=?)`)
      .bind(profile.id, userId, profile.username, profile.firstName, profile.lastName, profile.photoUrl, timestamp, timestamp, userId, profile.id),
    db.prepare(`UPDATE telegram_links SET username=?,expires_at=? WHERE telegram_id=? AND user_id=?`)
      .bind(profile.username, timestamp + LINK_TTL, profile.id, userId),
    db.prepare(`INSERT INTO telegram_links (id,user_id,telegram_id,username,linked_at,expires_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM telegram_auth_identities WHERE telegram_id=? AND user_id=? AND revoked_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE telegram_id=?)
      AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE user_id=?)`)
      .bind(crypto.randomUUID(), userId, profile.id, profile.username, timestamp, timestamp + LINK_TTL, profile.id, userId, profile.id, userId),
  ]);
  const saved = await db.prepare('SELECT i.user_id,i.revoked_at,u.status,u.is_demo FROM telegram_auth_identities i JOIN users u ON u.id=i.user_id WHERE i.telegram_id=?')
    .bind(profile.id).first<Row>();
  if (!saved || saved.revoked_at || saved.status !== 'active' || saved.is_demo) throw new AuthError('Не удалось безопасно связать Telegram с аккаунтом. Если у вас уже есть аккаунт, войдите обычным способом и подключите Telegram в кабинете.', 409);
  if (String(saved.user_id) !== userId) return String(saved.user_id);
  const conflicting = await db.prepare('SELECT telegram_id FROM telegram_links WHERE user_id=? AND telegram_id<>?').bind(userId, profile.id).first<Row>();
  if (conflicting) throw new AuthError('К аккаунту подключён другой Telegram. Войдите обычным способом и проверьте настройки привязки.', 409);
  return userId;
}

export async function finishTelegramLogin(request: Request): Promise<Response> {
  let stage = 'read-callback';
  try {
    const url = new URL(request.url), code = url.searchParams.get('code'), state = url.searchParams.get('state');
    stage = 'validate-state-cookie';
    if (!state || !sameSecret(cookieValue(request, STATE_COOKIE), state)) throw new AuthError('Сессия входа Telegram не совпадает с браузером. Начните вход заново.', 400);
    stage = 'consume-state';
    const saved = await consumeState(state);
    stage = 'check-provider-response';
    if (url.searchParams.has('error')) throw new AuthError('Вход через Telegram отменён. Вы можете попробовать ещё раз.', 401);
    if (!code || code.length > 4096) throw new AuthError('Telegram не завершил вход. Начните заново.', 400);
    stage = 'exchange-authorization-code';
    const token = await exchangeCode(code, String(saved.code_verifier), nextStage => { stage = nextStage; });
    stage = 'verify-id-token';
    const profile = await verifyIdToken(token, String(saved.nonce));
    stage = 'resolve-account';
    const userId = await resolveTelegramUser(profile);
    stage = 'check-account-status';
    const db = database();
    const status = await db.prepare('SELECT status FROM users WHERE id=?').bind(userId).first<Row>();
    if (!status || status.status !== 'active') throw new AuthError('Аккаунт ограничен. Вход недоступен.', 403);
    stage = 'create-session';
    await createAuthSession(userId);
    stage = 'build-success-redirect';
    const redirectUri = new URL(String(saved.return_to), url.origin);
    console.info('[telegram-oidc] callback completed', { stage: 'success' });
    return new Response(null, { status: 303, headers: { Location: redirectUri.toString(), 'Cache-Control': 'no-store', 'Set-Cookie': clearStateCookie() } });
  } catch (error) {
    console.error('[telegram-oidc] callback failed', {
      stage,
      errorType: error instanceof AuthError ? 'AuthError' : error instanceof Error ? error.name : 'UnknownError',
      status: error instanceof AuthError ? error.status : undefined,
      reason: error instanceof AuthError ? error.message : undefined,
      diagnostic: error instanceof Error
        ? error.message.split(/\\s+/).map(part => part.startsWith('https:') || part.startsWith('http:') ? '[url]' : part).join(' ').replace(/[A-Za-z0-9_~+/=-]{32,}/g, '[redacted]').slice(0, 160)
        : undefined,
      causeCode: error && typeof error === 'object' && 'cause' in error &&
        (error as { cause?: { code?: unknown } }).cause &&
        typeof (error as { cause?: { code?: unknown } }).cause?.code === 'string' &&
        /^[A-Z0-9_]{2,40}$/.test((error as { cause: { code: string } }).cause.code)
        ? (error as { cause: { code: string } }).cause.code
        : undefined,
    });
    throw error;
  }
}
