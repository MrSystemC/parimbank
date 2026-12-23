import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBackupArtifact } from '../scripts/backup-manager.mjs';
import { runGuardian } from '../scripts/guardian.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'parimbank-guardian-'));
const passphrase = 'guardian-test-passphrase-which-is-long-enough';
const backupDir = path.join(temp, 'backups');
const stateFile = path.join(temp, 'guardian-state.json');
const now = Date.now();
const archiveName = 'parimbank-production-20261221T120000Z.pbbackup';
const sql = Buffer.from('CREATE TABLE users(id TEXT PRIMARY KEY);\nINSERT INTO users VALUES (\'demo\');\n');
const artifact = createBackupArtifact(sql, passphrase, {
  databaseName: 'parimbank-production',
  databaseId: 'adae3cbe-0796-4307-84cb-ffee17f69811',
});
artifact.manifest.fileName = archiveName;
await mkdir(backupDir, { recursive: true });
await writeFile(path.join(backupDir, archiveName), artifact.file, { mode: 0o600 });
await writeFile(path.join(backupDir, archiveName + '.json'), JSON.stringify(artifact.manifest), { mode: 0o600 });

const env = {
  TELEGRAM_BOT_TOKEN: '123456:FAKE_GUARDIAN_TOKEN_01234567890123456789',
  TELEGRAM_BOT_USERNAME: 'parimbank_bot',
  TELEGRAM_WEBHOOK_URL: 'https://parimbank-telegram-webhook.example.workers.dev/webhook',
  TELEGRAM_BRIDGE_SECRET: 'fake-guardian-bridge-secret-which-is-long-enough',
  SITE_URL: 'https://parimbank.mr-systemc.workers.dev',
  GUARDIAN_TELEGRAM_CHAT_ID: '123456789',
  GUARDIAN_REMOTE_URL: 'https://watchdog.example.workers.dev/heartbeat',
  GUARDIAN_REMOTE_SECRET: 'fake-remote-watchdog-secret-long-enough-for-test',
  GUARDIAN_STATE_FILE: stateFile,
  GUARDIAN_CHECK_CRON: 'false',
  PARIMBANK_BACKUP_DIR: backupDir,
  PARIMBANK_BACKUP_PASSPHRASE: passphrase,
};
let workerEnabled = true;
let linked = true;
let webhookMatches = true;
let sentMessages = 0;
const calls = [];
const fetchImpl = async (input, init = {}) => {
  const url = new URL(String(input));
  const body = init.body ? JSON.parse(init.body) : {};
  calls.push({ url: url.href, method: init.method || 'GET', body });
  if (url.hostname === 'api.telegram.org') {
    const method = url.pathname.split('/').at(-1);
    if (method === 'getMe') return Response.json({ ok: true, result: { id: 1, is_bot: true, username: 'Parimbank_Bot' } });
    if (method === 'getWebhookInfo') return Response.json({ ok: true, result: {
      url: webhookMatches ? env.TELEGRAM_WEBHOOK_URL : 'https://wrong.example/webhook',
      pending_update_count: 0,
    } });
    if (method === 'sendMessage') { sentMessages++; return Response.json({ ok: true, result: { message_id: sentMessages } }); }
  }
  if (url.pathname === '/health') return Response.json({ ok: true, enabled: workerEnabled });
  if (url.pathname === '/heartbeat') return Response.json({ ok: true, receivedAt: new Date(now).toISOString() });
  if (url.pathname === '/api/telegram/bridge') return Response.json({ linked });
  throw new Error('Unexpected outbound request');
};
const logOutput = [];
const logger = { log(...values) { logOutput.push(values.join(' ')); }, warn(...values) { logOutput.push(values.join(' ')); }, error(...values) { logOutput.push(values.join(' ')); } };

try {
  let result = await runGuardian({ env, fetchImpl, now, logger });
  assert.equal(result.ok, true);
  assert.equal(result.notified, false);
  assert.equal(sentMessages, 0);
  assert(result.checks.some(item => item.id === 'backup_integrity' && item.ok));
  assert(result.checks.some(item => item.id === 'backup_freshness' && item.ok));
  assert(result.checks.some(item => item.id === 'telegram_site_link' && item.ok));
  assert(result.checks.some(item => item.id === 'remote_heartbeat' && item.ok));
  assert(calls.some(call => call.url === env.GUARDIAN_REMOTE_URL && call.body.version === '1'));
  console.log('PASS Guardian validates Telegram API, Worker health, bridge link, encrypted D1 backup and remote heartbeat');

  workerEnabled = false;
  result = await runGuardian({ env, fetchImpl, now: now + 1000, logger });
  assert.equal(result.ok, false);
  assert.equal(result.notified, true);
  assert.equal(sentMessages, 1);

  result = await runGuardian({ env, fetchImpl, now: now + 2000, logger });
  assert.equal(result.ok, false);
  assert.equal(result.notified, false);
  assert.equal(sentMessages, 1, 'Repeated identical incidents must not spam Telegram');

  workerEnabled = true;
  result = await runGuardian({ env, fetchImpl, now: now + 3000, logger });
  assert.equal(result.ok, true);
  assert.equal(result.notified, true);
  assert.equal(sentMessages, 2, 'Recovery must be announced once');

  result = await runGuardian({ env, fetchImpl, now: now + 4000, testAlert: true, logger });
  assert.equal(result.notified, true);
  assert.equal(sentMessages, 3);
  assert(!logOutput.join(' ').includes(env.TELEGRAM_BOT_TOKEN));
  assert(!logOutput.join(' ').includes(env.TELEGRAM_BRIDGE_SECRET));
  assert(!logOutput.join(' ').includes(env.GUARDIAN_REMOTE_SECRET));
  console.log('PASS Guardian sends transition/recovery alerts once, supports a test alert and does not leak secrets');
} finally {
  await rm(temp, { recursive: true, force: true });
}
