const HEARTBEAT_KEY = 'guardian_remote_heartbeat';
const ALERT_KEY = 'guardian_remote_alert_state';
const OFFLINE_AFTER_MS = 15 * 60_000;
const MAX_BODY_BYTES = 2048;
const encoder = new TextEncoder();

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  },
});
function secretValid(value) {
  return typeof value === 'string' && value.length >= 32 && value.length <= 256 && !/[\r\n]/.test(value);
}
function equalSecret(provided, expected) {
  if (!secretValid(provided) || !secretValid(expected)) return false;
  const a = encoder.encode(provided), b = encoder.encode(expected);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}
async function readBody(request) {
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return null;
  const declared = request.headers.get('Content-Length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
async function getRawValue(db, key) {
  const row = await db.prepare('SELECT value FROM app_meta WHERE key=?').bind(key).first();
  return typeof row?.value === 'string' ? row.value : null;
}
function parseValue(raw) {
  if (typeof raw !== 'string') return null;
  try { return JSON.parse(raw); } catch { return null; }
}
async function getValue(db, key) {
  return parseValue(await getRawValue(db, key));
}
async function putValue(db, key, value) {
  await db.prepare('INSERT INTO app_meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(key, JSON.stringify(value)).run();
}
async function compareAndSet(db, key, expectedRaw, value) {
  const serialized = JSON.stringify(value);
  if (expectedRaw === null) {
    const result = await db.prepare('INSERT OR IGNORE INTO app_meta (key,value) VALUES (?,?)')
      .bind(key, serialized).run();
    return Number(result.meta?.changes) === 1;
  }
  const result = await db.prepare('UPDATE app_meta SET value=? WHERE key=? AND value=?')
    .bind(serialized, key, expectedRaw).run();
  return Number(result.meta?.changes) === 1;
}
function validChatId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value)) return false;
  try { return BigInt(value) <= 4503599627370495n; } catch { return false; }
}
async function sendTelegram(env, text, fetchImpl = fetch) {
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(env.TELEGRAM_BOT_TOKEN || '') ||
      !validChatId(env.GUARDIAN_TELEGRAM_CHAT_ID)) return false;
  try {
    const response = await fetchImpl('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.GUARDIAN_TELEGRAM_CHAT_ID,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || response.status >= 300) return false;
    const result = await response.json();
    return result?.ok === true;
  } catch { return false; }
}
async function handleHeartbeat(request, env, now, fetchImpl = fetch) {
  const authorization = request.headers.get('Authorization') || '';
  const provided = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!equalSecret(provided, env.GUARDIAN_REMOTE_SECRET)) return json({ error: 'Unauthorized' }, 401);
  if (!env.DB) return json({ error: 'Storage unavailable' }, 503);
  const body = await readBody(request);
  if (!body || Object.keys(body).some(key => !['status', 'issueKey', 'version'].includes(key)) ||
      typeof body.status !== 'boolean' ||
      typeof body.issueKey !== 'string' || body.issueKey.length > 300 ||
      typeof body.version !== 'string' || body.version.length > 40) return json({ error: 'Invalid heartbeat' }, 400);

  const previous = await getValue(env.DB, HEARTBEAT_KEY);
  const heartbeat = {
    firstSeenAt: Number(previous?.firstSeenAt) || now,
    lastSeenAt: now,
    status: body.status,
    issueKey: body.issueKey,
    version: body.version,
  };
  await putValue(env.DB, HEARTBEAT_KEY, heartbeat);

  const alertRaw = await getRawValue(env.DB, ALERT_KEY);
  const alert = parseValue(alertRaw);
  let recovered = false;
  if (alert?.state === 'offline') {
    const sent = await sendTelegram(env, '🟢 ParIMBANK Guardian: Android снова на связи. Контрольный сигнал восстановлен.', fetchImpl);
    if (sent) {
      recovered = await compareAndSet(env.DB, ALERT_KEY, alertRaw, { state: 'online', changedAt: now });
    }
  }
  return json({ ok: true, receivedAt: new Date(now).toISOString(), recovered });
}
async function scheduledCheck(env, now = Date.now(), fetchImpl = fetch) {
  if (!env.DB) return { ok: false, reason: 'storage-unavailable' };
  const heartbeat = await getValue(env.DB, HEARTBEAT_KEY);
  if (!heartbeat || !Number.isFinite(heartbeat.lastSeenAt)) return { ok: true, armed: false };
  const ageMs = Math.max(0, now - heartbeat.lastSeenAt);
  if (ageMs <= OFFLINE_AFTER_MS) return { ok: true, armed: true, online: true };

  const latestHeartbeat = await getValue(env.DB, HEARTBEAT_KEY);
  if (!latestHeartbeat || now - latestHeartbeat.lastSeenAt <= OFFLINE_AFTER_MS) return { ok: true, armed: true, online: true };
  const alertRaw = await getRawValue(env.DB, ALERT_KEY);
  const previous = parseValue(alertRaw);
  if (previous?.state === 'offline') return { ok: true, armed: true, online: false, notified: false };
  if (previous?.state === 'pending' && Number.isFinite(previous.changedAt) && now - previous.changedAt <= 2 * 60_000) {
    return { ok: true, armed: true, online: false, notified: false };
  }

  const pending = { state: 'pending', changedAt: now };
  const claimed = await compareAndSet(env.DB, ALERT_KEY, alertRaw, pending);
  if (!claimed) return { ok: true, armed: true, online: false, notified: false };
  const ageMinutes = Math.floor((now - latestHeartbeat.lastSeenAt) / 60_000);
  const sent = await sendTelegram(env,
    '🔴 ParIMBANK Guardian: Android не выходит на связь более 15 минут. Последний контрольный сигнал был ' +
    ageMinutes + ' мин. назад. Проверьте Termux, Debian и cron.', fetchImpl);
  await compareAndSet(env.DB, ALERT_KEY, JSON.stringify(pending), { state: sent ? 'offline' : 'online', changedAt: sent ? now : null });
  return { ok: true, armed: true, online: false, notified: sent };
}

export function createGuardianWatchdog({ fetchImpl = fetch, now = Date.now } = {}) {
  async function fetchHandler(request, env) {
    const url = new URL(request.url);
    if (url.search || url.hash) return json({ error: 'Not found' }, 404);
    if (url.pathname === '/health') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      return json({ ok: true, service: 'parimbank-guardian-watchdog' });
    }
    if (url.pathname === '/heartbeat') {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
      return handleHeartbeat(request, env, now(), fetchImpl);
    }
    return json({ error: 'Not found' }, 404);
  }
  async function scheduledHandler(_controller, env) {
    return scheduledCheck(env, now(), fetchImpl);
  }
  return {
    async fetch(request, env) {
      try { return await fetchHandler(request, env); }
      catch {
        return json({ error: 'Service temporarily unavailable' }, 503);
      }
    },
    async scheduled(controller, env, context) {
      context.waitUntil(scheduledHandler(controller, env).catch(() => undefined));
    },
  };
}
const worker = createGuardianWatchdog();
export default worker;
