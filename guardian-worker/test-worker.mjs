import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createGuardianWatchdog } from './worker.mjs';

const database = new DatabaseSync(':memory:');
database.exec('CREATE TABLE app_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
class Statement {
  constructor(sql, values = []) { this.sql = sql; this.values = values; }
  bind(...values) { return new Statement(this.sql, values); }
  async first() { return database.prepare(this.sql).get(...this.values) || null; }
  async run() { return { meta: { changes: Number(database.prepare(this.sql).run(...this.values).changes) } }; }
}
const DB = { prepare: sql => new Statement(sql) };
const secret = 'remote-watchdog-secret-long-enough-for-test';
const token = '123456:FAKE_GUARDIAN_TOKEN_01234567890123456789';
const chatId = '123456789';
const env = {
  DB,
  GUARDIAN_REMOTE_SECRET: secret,
  TELEGRAM_BOT_TOKEN: token,
  GUARDIAN_TELEGRAM_CHAT_ID: chatId,
};
let clock = Date.parse('2026-12-22T12:00:00.000Z');
const messages = [];
const requests = [];
const fetchImpl = async (input, init = {}) => {
  const url = new URL(String(input));
  const body = init.body ? JSON.parse(init.body) : {};
  requests.push({ url: url.href, body });
  if (url.hostname === 'api.telegram.org' && url.pathname.endsWith('/sendMessage')) {
    messages.push(body);
    return Response.json({ ok: true, result: { message_id: messages.length } });
  }
  throw new Error('Unexpected request');
};
const worker = createGuardianWatchdog({ fetchImpl, now: () => clock });
const request = (path, options = {}) => new Request('https://watchdog.example.workers.dev' + path, options);
const schedule = async () => {
  let pending;
  await worker.scheduled({ scheduledTime: clock }, env, { waitUntil(value) { pending = value; } });
  await pending;
};
const heartbeat = (payload, authorization = 'Bearer ' + secret) => worker.fetch(request('/heartbeat', {
  method: 'POST',
  headers: { Authorization: authorization, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
}), env);

try {
  let response = await worker.fetch(request('/health'), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'parimbank-guardian-watchdog' });

  response = await heartbeat({ status: true, issueKey: '', version: '1' }, 'Bearer wrong');
  assert.equal(response.status, 401);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM app_meta').get().n, 0);

  response = await heartbeat({ status: true, issueKey: '', version: '1', unexpected: 'field' });
  assert.equal(response.status, 400);

  response = await heartbeat({ status: true, issueKey: '', version: '1' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(messages.length, 0);
  console.log('PASS remote watchdog authenticates heartbeat and stores only validated status');

  clock += 16 * 60_000;
  await Promise.all([schedule(), schedule()]);
  assert.equal(messages.length, 1, 'Concurrent stale cron runs must claim and send only one outage alert');
  assert.match(messages[0].text, /Android не выходит на связь/);
  assert.equal(JSON.parse(database.prepare('SELECT value FROM app_meta WHERE key=?').get('guardian_remote_alert_state').value).state, 'offline');

  clock += 5 * 60_000;
  await schedule();
  assert.equal(messages.length, 1, 'Repeated offline cron ticks must not spam Telegram');

  response = await heartbeat({ status: true, issueKey: '', version: '1' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).recovered, true);
  assert.equal(messages.length, 2);
  assert.match(messages[1].text, /снова на связи/);
  assert.equal(JSON.parse(database.prepare('SELECT value FROM app_meta WHERE key=?').get('guardian_remote_alert_state').value).state, 'online');
  console.log('PASS remote watchdog sends one offline alert and one recovery notification');

  clock += 16 * 60_000;
  await schedule();
  assert.equal(messages.length, 3, 'A later independent outage must notify again');

  response = await worker.fetch(request('/heartbeat?unexpected=1', { method: 'POST' }), env);
  assert.equal(response.status, 404);
  response = await worker.fetch(request('/heartbeat', { method: 'GET' }), env);
  assert.equal(response.status, 405);
  assert(!JSON.stringify(messages).includes(secret));
  assert(!JSON.stringify(messages).includes(token));
  console.log('PASS remote watchdog enforces route/method boundaries and never sends credentials to Telegram');
} finally {
  database.close();
}
