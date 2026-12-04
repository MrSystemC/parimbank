import { timingSafeEqual } from 'node:crypto';
import { createClients, loadConfig, ConfigurationError, ServiceError } from './client.mjs';
import { createHandler } from './handler.mjs';

const MAX_UPDATE_BYTES = 256 * 1024;
const encoder = new TextEncoder();
class HttpError extends Error { constructor(status) { super('Invalid webhook request.'); this.status = status; } }
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra } });

export function workerEnabled(environment) {
  const value = environment.BOT_ENABLED;
  if (value === undefined) return false;
  if (typeof value !== 'string' || !['true', 'false'].includes(value.trim())) throw new ConfigurationError('BOT_ENABLED must be true or false.');
  return value.trim() === 'true';
}
function webhookSecret(environment) {
  const secret = environment.TELEGRAM_WEBHOOK_SECRET;
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) throw new ConfigurationError('TELEGRAM_WEBHOOK_SECRET must contain 32–256 URL-safe characters.');
  return secret;
}
export function authorizedWebhook(provided, expected) {
  if (typeof provided !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(provided)) return false;
  const actualBytes = encoder.encode(provided), expectedBytes = encoder.encode(expected);
  return actualBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(actualBytes, expectedBytes);
}
async function readUpdate(request, signal) {
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415);
  const declared = request.headers.get('Content-Length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_UPDATE_BYTES) throw new HttpError(413);
  if (!request.body) throw new HttpError(400);
  const reader = request.body.getReader(), chunks = []; let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read(); signal.throwIfAborted(); if (done) break;
      size += value.byteLength; if (size > MAX_UPDATE_BYTES) { cancel(); throw new HttpError(413); }
      chunks.push(value);
    }
  } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let cursor = 0;
  for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.byteLength; }
  let update;
  try { update = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new HttpError(400); }
  if (!update || typeof update !== 'object' || Array.isArray(update) || !Number.isSafeInteger(update.update_id) || update.update_id < 0) throw new HttpError(400);
  return update;
}


const MINIAPP_SESSION_TTL = 30 * 60;
const MINIAPP_INITDATA_MAX_AGE = 24 * 60 * 60;
const MINIAPP_BODY_LIMIT = 16 * 1024;
const toBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
const fromBase64Url = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)), char => char.charCodeAt(0));
function equalBytes(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) || left.length !== right.length) return false;
  let mismatch = 0; for (let index = 0; index < left.length; index++) mismatch |= left[index] ^ right[index];
  return mismatch === 0;
}
async function hmac(rawKey, message) {
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
}
export async function validateMiniAppInitData(initData, botToken, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof initData !== 'string' || initData.length < 20 || initData.length > 8192) throw new HttpError(401);
  const params = new URLSearchParams(initData), entries = [...params.entries()];
  if (entries.length < 3 || entries.length > 32 || new Set(entries.map(([key]) => key)).size !== entries.length) throw new HttpError(401);
  const suppliedHash = params.get('hash');
  if (!suppliedHash || !/^[a-f0-9]{64}$/i.test(suppliedHash)) throw new HttpError(401);
  const checkString = entries.filter(([key]) => key !== 'hash').sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => key + '=' + value).join('\n');
  const secretKey = await hmac(encoder.encode('WebAppData'), encoder.encode(botToken));
  const calculated = await hmac(secretKey, encoder.encode(checkString));
  const received = Uint8Array.from(suppliedHash.match(/.{2}/g), value => parseInt(value, 16));
  if (!equalBytes(calculated, received)) throw new HttpError(401);
  const authDate = Number(params.get('auth_date'));
  if (!Number.isSafeInteger(authDate) || authDate <= 0 || authDate > nowSeconds + 60 || nowSeconds - authDate > MINIAPP_INITDATA_MAX_AGE) throw new HttpError(401);
  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { throw new HttpError(401); }
  if (!user || typeof user !== 'object' || Array.isArray(user) || !Number.isSafeInteger(user.id) || user.id < 1 || user.id > 4503599627370495 || user.is_bot === true) throw new HttpError(401);
  return String(user.id);
}
function miniAppSessionSecret(environment) {
  const secret = environment.MINIAPP_SESSION_SECRET;
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 256 || /[\r\n]/.test(secret)) throw new ConfigurationError('MINIAPP_SESSION_SECRET must contain 32–256 characters.');
  return encoder.encode(secret);
}
async function issueMiniAppSession(telegramId, environment, nowMs = Date.now()) {
  const payload = toBase64Url(encoder.encode(JSON.stringify({ aud: 'parimbank-miniapp', sub: telegramId, exp: Math.floor(nowMs / 1000) + MINIAPP_SESSION_TTL, nonce: toBase64Url(crypto.getRandomValues(new Uint8Array(12))) })));
  const signature = toBase64Url(await hmac(miniAppSessionSecret(environment), encoder.encode(payload)));
  return payload + '.' + signature;
}
async function verifyMiniAppSession(request, environment, nowMs = Date.now()) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || token.length > 2048) throw new HttpError(401);
  const parts = token.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) throw new HttpError(401);
  let expected, signature, payload;
  try {
    expected = await hmac(miniAppSessionSecret(environment), encoder.encode(parts[0]));
    signature = fromBase64Url(parts[1]);
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
  } catch { throw new HttpError(401); }
  if (!equalBytes(expected, signature) || payload?.aud !== 'parimbank-miniapp' || typeof payload.sub !== 'string' || !/^[1-9][0-9]{0,15}$/.test(payload.sub) || !Number.isSafeInteger(payload.exp) || payload.exp <= Math.floor(nowMs / 1000) || typeof payload.nonce !== 'string') throw new HttpError(401);
  return payload.sub;
}
async function readMiniAppBody(request) {
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415);
  const declared = request.headers.get('Content-Length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > MINIAPP_BODY_LIMIT) throw new HttpError(413);
  if (!request.body) throw new HttpError(400);
  const reader = request.body.getReader(), chunks = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MINIAPP_BODY_LIMIT) { await reader.cancel(); throw new HttpError(413); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new HttpError(400); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400);
  return value;
}
function sameMiniAppOrigin(request) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403);
}
function miniAppFailure(error, logger) {
  if (error instanceof HttpError) return json({ error: error.status === 401 ? 'Сеанс Telegram истёк. Закройте Mini App и откройте его заново.' : 'Некорректный запрос.' }, error.status);
  if (error instanceof ServiceError) {
    const status = [401, 403, 404, 409, 429].includes(error.status) ? error.status : 503;
    return json({ error: error.userMessage || (status === 403 ? 'Сначала подключите Telegram к аккаунту на сайте.' : status === 409 ? 'Действие сейчас недоступно. Обновите данные и попробуйте снова.' : status === 429 ? 'Слишком много запросов. Немного подождите.' : 'Сервис временно недоступен. Попробуйте позже.') }, status);
  }
  logger.warn('Mini App request failed.');
  return json({ error: 'Не удалось выполнить запрос. Попробуйте позже.' }, 500);
}

/** Stateless transport; mutation deduplication remains in the Site bridge. */
export function createWebhookWorker({ fetchImpl = fetch, logger = console, deadlineMs = 25000, now = Date.now, makeHandler = createHandler } = {}) {
  let identityCache = null;
  function makeSiteFetch(environment) {
    const site = environment.PARIMBANK_SITE;
    return site ? (url, init) => site.fetch(new Request(url, init)) : fetchImpl;
  }
  async function verifyIdentity(config, clients, signal) {
    const key = `${config.token}\0${config.expectedBotUsername}`;
    if (identityCache?.key === key && identityCache.expiresAt > now()) return identityCache.username;
    // Cache only completed checks, never another request's abortable promise.
    const me = await clients.telegram('getMe', {}, signal); signal.throwIfAborted();
    if (!me?.is_bot || typeof me.username !== 'string' || me.username.toLowerCase() !== config.expectedBotUsername) throw new ConfigurationError('Telegram bot identity does not match TELEGRAM_BOT_USERNAME.');
    identityCache = { key, username: me.username, expiresAt: now() + 60000 };
    return me.username;
  }
  return {
    async fetch(request, environment, context) {
      const url = new URL(request.url);
      if (url.search) return json({ error: 'Not found.' }, 404);
      if (url.pathname === '/health') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET' });
        try { return json({ ok: true, enabled: workerEnabled(environment) }); }
        catch { return json({ error: 'Worker configuration is invalid.' }, 503); }
      }
      if (url.pathname.startsWith('/api/miniapp/')) {
        if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
        if (url.search) return json({ error: 'Invalid request.' }, 400);
        try {
          if (!workerEnabled(environment)) return json({ error: 'Mini App is paused.' }, 503);
          const config = loadConfig(environment);
          if (!config.expectedBotUsername) throw new ConfigurationError('TELEGRAM_BOT_USERNAME is required.');
          const siteFetch = makeSiteFetch(environment);
          const signal = AbortSignal.timeout(25000), clients = createClients(config, fetchImpl, siteFetch);
          await verifyIdentity(config, clients, signal);
          if (url.pathname === '/api/miniapp/session') {
            if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
            sameMiniAppOrigin(request);
            const body = await readMiniAppBody(request);
            const telegramId = await validateMiniAppInitData(body.initData, config.token, Math.floor(now() / 1000));
            const status = await clients.bridge(telegramId, 'status', {}, signal);
            if (!status.linked) return json({ linked: false, linkUrl: config.siteOrigin + '/telegram' });
            const token = await issueMiniAppSession(telegramId, environment, now());
            const state = await clients.bridge(telegramId, 'state', {}, signal);
            return json({ linked: true, token, expiresIn: MINIAPP_SESSION_TTL, siteUrl: config.siteOrigin, state });
          }
          const telegramId = await verifyMiniAppSession(request, environment, now());
          const status = await clients.bridge(telegramId, 'status', {}, signal);
          if (!status.linked) return json({ error: 'Связь с аккаунтом сайта истекла. Подключите Telegram заново.' }, 403);
          const imageMatch = /^\/api\/miniapp\/image\/([0-9a-f-]{36})$/i.exec(url.pathname);
          if (imageMatch && request.method === 'GET') {
            const imageUrl = new URL('/api/telegram/image', config.siteOrigin);
            imageUrl.searchParams.set('telegramId', telegramId);
            imageUrl.searchParams.set('imageId', imageMatch[1]);
            const imageResponse = await siteFetch(imageUrl, {
              method: 'GET', redirect: 'manual',
              headers: {
                ...(config.serviceToken ? { 'OAI-Sites-Authorization': 'Bearer ' + config.serviceToken } : {}),
                Authorization: 'Bearer ' + config.bridgeSecret,
              },
              signal,
            });
            if (imageResponse.status >= 300 && imageResponse.status < 400) {
              void imageResponse.body?.cancel().catch(() => {});
              return json({ error: 'Изображение временно недоступно.' }, 502);
            }
            if (!imageResponse.ok) {
              void imageResponse.body?.cancel().catch(() => {});
              return json({ error: imageResponse.status === 404 ? 'Изображение не найдено.' : 'Не удалось загрузить изображение.' }, imageResponse.status === 404 ? 404 : 502);
            }
            const contentType = imageResponse.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
            const declaredLength = Number(imageResponse.headers.get('Content-Length') || 0);
            if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType) || declaredLength > 1_500_000) {
              void imageResponse.body?.cancel().catch(() => {});
              return json({ error: 'Недопустимый формат изображения.' }, 502);
            }
            const bytes = await imageResponse.arrayBuffer();
            if (bytes.byteLength < 1 || bytes.byteLength > 1_500_000) return json({ error: 'Недопустимый размер изображения.' }, 502);
            return new Response(bytes, { headers: {
              'Content-Type': contentType,
              'Content-Length': String(bytes.byteLength),
              'Cache-Control': 'private, max-age=120',
              'X-Content-Type-Options': 'nosniff',
              'Cross-Origin-Resource-Policy': 'same-origin',
            } });
          }
          if (url.pathname === '/api/miniapp/state' && request.method === 'GET') {
            return json({ state: await clients.bridge(telegramId, 'state', {}, signal) });
          }
          if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
          sameMiniAppOrigin(request);
          const body = await readMiniAppBody(request);
          if (url.pathname === '/api/miniapp/prepare-buy') {
            if (typeof body.eventId !== 'string' || !body.eventId.trim() || body.eventId.length > 100 || !Number.isSafeInteger(body.quantity) || body.quantity < 1 || body.quantity > 20 || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)) throw new HttpError(400);
            return json(await clients.bridge(telegramId, 'prepareBuy', { eventId: body.eventId, quantity: body.quantity, requestId: body.requestId }, signal));
          }
          if (url.pathname === '/api/miniapp/confirm-buy') {
            if (typeof body.intentId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.intentId)) throw new HttpError(400);
            return json({ state: await clients.bridge(telegramId, 'confirmBuy', { intentId: body.intentId }, signal) });
          }
          if (url.pathname === '/api/miniapp/request-coins') {
            if (!Number.isSafeInteger(body.amount) || body.amount < 1 || body.amount > 100000 || typeof body.message !== 'string' || body.message.trim().length < 3 || body.message.trim().length > 1000 || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)) throw new HttpError(400);
            return json({ state: await clients.bridge(telegramId, 'requestCoins', { amount: body.amount, message: body.message.trim(), requestId: body.requestId }, signal) });
          }
          return json({ error: 'Not found.' }, 404);
        } catch (error) { return miniAppFailure(error, logger); }
      }
      if (url.pathname !== '/webhook') return json({ error: 'Not found.' }, 404);
      if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
      let config;
      try {
        if (!workerEnabled(environment)) return json({ error: 'Bot is paused.' }, 503);
        const secret = webhookSecret(environment);
        if (!authorizedWebhook(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), secret)) return json({ error: 'Unauthorized.' }, 401);
        config = loadConfig(environment);
        if (!config.expectedBotUsername) throw new ConfigurationError('TELEGRAM_BOT_USERNAME is required for the webhook worker.');
      } catch { logger.warn('Webhook configuration is incomplete or invalid.'); return json({ error: 'Bot is not ready.' }, 503); }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new DOMException('Webhook processing deadline exceeded.', 'TimeoutError')), deadlineMs);
      let rejectDeadline;
      const deadline = new Promise((_, reject) => { rejectDeadline = () => reject(controller.signal.reason); controller.signal.addEventListener('abort', rejectDeadline, { once: true }); });
      const processing = (async () => {
        const update = await readUpdate(request, controller.signal), clients = createClients(config, fetchImpl, makeSiteFetch(environment));
        // Identity failures are configuration errors, not chat-delivery errors.
        const botUsername = await verifyIdentity(config, clients, controller.signal);
        try { await makeHandler({ clients, siteOrigin: config.siteOrigin, botUsername, miniAppUrl: new URL(request.url).origin }).handle(update, controller.signal); }
        catch (error) {
          if (!(error instanceof ServiceError) || error.service !== 'telegram' || ![400, 403].includes(error.status)) throw error;
          logger.warn('Telegram could not receive this chat response; update acknowledged.');
        }
        return json({ ok: true });
      })();
      // Protect the same bounded operation after disconnect, never early-ACK it.
      context?.waitUntil?.(processing.then(() => undefined, () => undefined));
      try { return await Promise.race([processing, deadline]); }
      catch (error) {
        if (error instanceof HttpError) return json({ error: 'Invalid webhook request.' }, error.status);
        if (controller.signal.aborted || error instanceof ConfigurationError || error instanceof ServiceError) {
          logger.warn('Webhook processing is temporarily unavailable; Telegram should retry.');
          return json({ error: 'Processing unavailable.' }, 503, { 'Retry-After': String(error instanceof ServiceError && error.retryAfter ? error.retryAfter : 5) });
        }
        logger.warn('Webhook processing failed; Telegram should retry.');
        return json({ error: 'Processing failed.' }, 500);
      } finally { clearTimeout(timeout); controller.signal.removeEventListener('abort', rejectDeadline); }
    },
  };
}
export default createWebhookWorker();
