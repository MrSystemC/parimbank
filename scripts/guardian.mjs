#!/usr/bin/env node
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyBackupFile } from './backup-manager.mjs';

const DEFAULT_SITE_URL = 'https://parimbank.mr-systemc.workers.dev';
const DEFAULT_MAX_BACKUP_AGE_HOURS = 30;
const DEFAULT_MAX_WEBHOOK_ERROR_AGE_SECONDS = 900;
const json = async response => {
  try { return await response.json(); } catch { return null; }
};
const timeoutSignal = ms => AbortSignal.timeout(Math.max(1000, Math.min(30000, Number(ms) || 10000)));
const check = (checks, id, ok, detail, severity = 'critical') => checks.push({ id, ok: Boolean(ok), detail, severity });

function safeUrl(value, pathName) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/webhook' || url.search || url.hash) throw new Error('Ожидается точный HTTPS URL Telegram webhook без параметров.');
  url.pathname = pathName;
  return url;
}
async function requestJson(fetchImpl, url, init = {}) {
  const response = await fetchImpl(url, { ...init, redirect: 'manual', signal: init.signal || timeoutSignal(10000) });
  const body = await json(response);
  if (response.status >= 300 && response.status < 400) throw new Error('Сервис вернул неожиданный redirect.');
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return body;
}
async function telegramApi(fetchImpl, token, method, payload = {}) {
  const body = await requestJson(fetchImpl, 'https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!body || body.ok !== true) throw new Error('Telegram API отклонил запрос.');
  return body.result;
}
async function readBridgeSecret(env) {
  if (typeof env.TELEGRAM_BRIDGE_SECRET === 'string' && env.TELEGRAM_BRIDGE_SECRET.length >= 32) return env.TELEGRAM_BRIDGE_SECRET.trim();
  const file = env.PARIMBANK_BRIDGE_SECRET_FILE || path.join(homedir(), '.config/parimbank/production-bridge.secret');
  const value = (await readFile(file, 'utf8')).trim();
  if (value.length < 32 || value.length > 256 || /[\r\n]/.test(value)) throw new Error('Bridge secret отсутствует или имеет неверный формат.');
  return value;
}
async function readState(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
async function writeState(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.tmp-' + process.pid;
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, file);
}
async function latestBackup(directory) {
  let names;
  try { names = await readdir(directory); } catch { return null; }
  const files = names.filter(name => /^parimbank-production-\d{8}T\d{6}Z\.pbbackup$/.test(name)).sort();
  if (!files.length) return null;
  const file = path.join(directory, files.at(-1));
  const info = await stat(file);
  if (!info.isFile()) return null;
  return { file, name: files.at(-1), size: info.size, mtimeMs: info.mtimeMs };
}
async function checkBackup(env, checks, now, previous) {
  const directory = path.resolve(env.PARIMBANK_BACKUP_DIR || path.join(homedir(), 'ParIMBANK-backups'));
  const latest = await latestBackup(directory);
  if (!latest) {
    check(checks, 'backup_missing', false, 'Локальная Production D1-копия не найдена.');
    return { backupVerification: null, usbVerification: null };
  }
  try {
    const passphrase = env.PARIMBANK_BACKUP_PASSPHRASE;
    if (!passphrase) throw new Error('Не задан пароль резервной копии.');
    const manifestPath = latest.file + '.json';
    const manifestInfo = await stat(manifestPath);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.format !== 'parimbank-d1-backup-manifest-v1' || typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
      throw new Error('Манифест резервной копии имеет неверный формат.');
    }
    const createdAt = Date.parse(manifest.createdAt);
    if (!Number.isFinite(createdAt)) throw new Error('В манифесте некорректная дата создания.');
    const ageHours = Math.max(0, (now - createdAt) / 3_600_000);
    const maxAge = Number(env.GUARDIAN_MAX_BACKUP_AGE_HOURS) || DEFAULT_MAX_BACKUP_AGE_HOURS;
    const cache = previous.backupVerification;
    const cacheValid = cache?.name === latest.name &&
      cache.size === latest.size && cache.mtimeMs === latest.mtimeMs &&
      cache.manifestMtimeMs === manifestInfo.mtimeMs &&
      Number.isFinite(cache.verifiedAt) && now - cache.verifiedAt < 6 * 60 * 60_000;
    let backupVerification = cacheValid ? cache : null;
    if (!cacheValid) {
      await verifyBackupFile(latest.file, passphrase);
      backupVerification = {
        name: latest.name,
        size: latest.size,
        mtimeMs: latest.mtimeMs,
        manifestMtimeMs: manifestInfo.mtimeMs,
        verifiedAt: now,
      };
    }
    check(checks, 'backup_integrity', true,
      cacheValid ? 'Последняя копия уже проходила полную криптографическую проверку; файл не менялся.' :
        'Последняя копия прошла AES-256-GCM, SHA-256 и расшифровку.');
    check(checks, 'backup_freshness', ageHours <= maxAge,
      ageHours <= maxAge
        ? 'Последняя копия создана ' + ageHours.toFixed(1) + ' ч назад.'
        : 'Последняя копия устарела: ' + ageHours.toFixed(1) + ' ч; предел ' + maxAge + ' ч.');
    const usbVerification = await checkUsb(env, checks, latest, passphrase, manifest.sha256, now, previous.usbVerification);
    return { backupVerification, usbVerification };
  } catch (error) {
    check(checks, 'backup_integrity', false, error instanceof Error ? error.message : 'Не удалось проверить архив.');
    return { backupVerification: null, usbVerification: null };
  }
}
async function checkUsb(env, checks, latest, passphrase, sourceSha, now, previousCache) {
  const directory = env.PARIMBANK_USB_BACKUP_DIR?.trim();
  if (!directory) {
    const required = env.GUARDIAN_REQUIRE_USB === 'true';
    check(checks, 'usb_backup', !required,
      required ? 'USB обязателен, но PARIMBANK_USB_BACKUP_DIR не настроен.' : 'USB-копия не настроена; локальная копия проверяется отдельно.',
      required ? 'critical' : 'info');
    return null;
  }
  const marker = path.join(directory, '.parimbank-usb-backup');
  try {
    const markerInfo = await stat(marker);
    if (!markerInfo.isFile()) throw new Error('Маркер USB не является обычным файлом.');
    const target = path.join(directory, latest.name);
    const targetInfo = await stat(target);
    if (!targetInfo.isFile()) throw new Error('На USB нет последнего архива.');
    const targetManifestPath = target + '.json';
    const targetManifestInfo = await stat(targetManifestPath);
    const targetManifest = JSON.parse(await readFile(targetManifestPath, 'utf8'));
    if (targetManifest.sha256 !== sourceSha) throw new Error('SHA-256 USB-манифеста не совпадает с локальным архивом.');
    const cacheValid = previousCache?.name === latest.name &&
      previousCache.size === targetInfo.size && previousCache.mtimeMs === targetInfo.mtimeMs &&
      previousCache.manifestMtimeMs === targetManifestInfo.mtimeMs &&
      Number.isFinite(previousCache.verifiedAt) && now - previousCache.verifiedAt < 6 * 60 * 60_000;
    let usbVerification = cacheValid ? previousCache : null;
    if (!cacheValid) {
      const verified = await verifyBackupFile(target, passphrase);
      if (verified.manifest.sha256 !== sourceSha) throw new Error('SHA-256 USB-копии не совпадает с локальным архивом.');
      usbVerification = {
        name: latest.name,
        size: targetInfo.size,
        mtimeMs: targetInfo.mtimeMs,
        manifestMtimeMs: targetManifestInfo.mtimeMs,
        verifiedAt: now,
      };
    }
    check(checks, 'usb_backup', true,
      cacheValid ? 'USB-копия ранее прошла полную проверку; файл не менялся.' :
        'Последний архив на USB прошёл проверку и совпадает с локальным.');
    return usbVerification;
  } catch (error) {
    const required = env.GUARDIAN_REQUIRE_USB === 'true';
    const unavailable = error?.code === 'ENOENT';
    const optionalMissing = !required && unavailable;
    check(checks, 'usb_backup', optionalMissing,
      optionalMissing
        ? 'USB не подключён; локальная резервная копия остаётся основной.'
        : (error instanceof Error ? error.message : 'USB-копия недоступна.'),
      optionalMissing ? 'info' : required ? 'critical' : 'warning');
    return null;
  }
}
function checkCron(checks, env) {
  if (env.GUARDIAN_CHECK_CRON === 'false') {
    check(checks, 'cron', true, 'Проверка cron отключена.', 'info');
    return;
  }
  try {
    const output = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const hasDaily = output.includes('# PARIMBANK_DAILY_BACKUP');
    const hasGuardian = output.includes('# PARIMBANK_GUARDIAN');
    check(checks, 'backup_cron', hasDaily, hasDaily ? 'Ежедневное резервирование присутствует в crontab.' : 'В crontab отсутствует ежедневное задание резервирования.');
    check(checks, 'guardian_cron', hasGuardian, hasGuardian ? 'Проверка Guardian запланирована.' : 'В crontab отсутствует задание Guardian.');
  } catch {
    check(checks, 'cron', false, 'Не удалось прочитать crontab. Убедитесь, что cron установлен и запущен.');
  }
}
async function runChecks({ env, fetchImpl, now, previous }) {
  const checks = [];
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const username = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '').toLowerCase();
  const webhookUrl = env.TELEGRAM_WEBHOOK_URL?.trim();
  const chatId = env.GUARDIAN_TELEGRAM_CHAT_ID?.trim();

  if (!token || !/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(token)) {
    check(checks, 'telegram_token', false, 'Не задан корректный TELEGRAM_BOT_TOKEN.');
  } else {
    try {
      const me = await telegramApi(fetchImpl, token, 'getMe');
      check(checks, 'telegram_identity', Boolean(me?.is_bot && me.username?.toLowerCase() === username),
        me?.username ? 'Telegram подтвердил бота @' + me.username + '.' : 'Telegram не подтвердил ожидаемую личность бота.');
      if (!webhookUrl) {
        check(checks, 'telegram_webhook', false, 'Не задан TELEGRAM_WEBHOOK_URL.');
      } else {
        const info = await telegramApi(fetchImpl, token, 'getWebhookInfo');
        const expected = new URL(webhookUrl).href;
        check(checks, 'telegram_webhook_url', info?.url === expected,
          info?.url === expected ? 'Webhook указывает на Production Worker.' : 'Webhook не совпадает с ожидаемым Production URL.');
        const recentError = Number(info?.last_error_date) > 0 && now / 1000 - Number(info.last_error_date) <= DEFAULT_MAX_WEBHOOK_ERROR_AGE_SECONDS;
        check(checks, 'telegram_webhook_delivery', !recentError,
          recentError ? 'Telegram сообщает о недавней ошибке доставки: ' + String(info.last_error_message || 'неизвестная ошибка').slice(0, 180)
            : 'Недавних ошибок доставки Telegram не сообщает.');
        const pending = Number(info?.pending_update_count) || 0;
        check(checks, 'telegram_pending', pending < 20,
          pending < 20 ? 'В очереди Telegram: ' + pending + ' обновлений.' : 'В очереди Telegram накопилось ' + pending + ' обновлений.',
          pending < 20 ? 'info' : 'warning');
      }
    } catch {
      check(checks, 'telegram_api', false, 'Не удалось проверить Telegram Bot API.');
    }
  }

  if (webhookUrl) {
    try {
      const healthUrl = safeUrl(webhookUrl, '/health');
      const health = await requestJson(fetchImpl, healthUrl, { method: 'GET' });
      check(checks, 'telegram_worker', health?.ok === true && health?.enabled === true,
        health?.enabled === true ? 'Telegram Worker доступен и включён.' : 'Telegram Worker недоступен или выключен.');
    } catch {
      check(checks, 'telegram_worker', false, 'Telegram Worker /health не прошёл проверку.');
    }
  }

  const siteUrl = env.PARIMBANK_SITE_URL?.trim() || env.SITE_URL?.trim() || DEFAULT_SITE_URL;
  let bridgeUrl = null;
  try {
    const siteOrigin = new URL(siteUrl);
    if (siteOrigin.protocol !== 'https:' || siteOrigin.username || siteOrigin.password || siteOrigin.pathname !== '/' || siteOrigin.search || siteOrigin.hash) {
      throw new Error('Основной сайт должен быть HTTPS-origin без пути и параметров.');
    }
    bridgeUrl = new URL('/api/telegram/bridge', siteOrigin);
  } catch {
    check(checks, 'site_url', false, 'Основной сайт должен быть корректным HTTPS-origin без пути и параметров.');
  }
  if (!chatId || !/^[1-9]\d{0,15}$/.test(chatId) || BigInt(chatId) > 4503599627370495n) {
    check(checks, 'telegram_link_config', false, 'Не задан GUARDIAN_TELEGRAM_CHAT_ID (числовой ID личного чата и связанного аккаунта).');
  } else if (bridgeUrl) {
    try {
      const bridgeSecret = await readBridgeSecret(env);
      const response = await requestJson(fetchImpl, bridgeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bridgeSecret },
        body: JSON.stringify({ telegramId: chatId, kind: 'status', chatType: 'private' }),
      });
      check(checks, 'telegram_site_link', response?.linked === true,
        response?.linked === true ? 'Привязка Telegram к Production-аккаунту подтверждена.' : 'Telegram ID не привязан к Production-аккаунту.');
    } catch {
      check(checks, 'telegram_site_link', false, 'Не удалось проверить привязку Telegram к основному сайту.');
    }
  } else {
    check(checks, 'telegram_site_link', false, 'Невозможно проверить привязку: адрес основного сайта некорректен.');
  }

  const backupCache = await checkBackup(env, checks, now, previous);
  checkCron(checks, env);
  return { checks, chatId, token, ...backupCache };
}
async function sendRemoteHeartbeat({ env, fetchImpl, now, checks }) {
  const endpoint = env.GUARDIAN_REMOTE_URL?.trim();
  const secret = env.GUARDIAN_REMOTE_SECRET?.trim();
  if (!endpoint && !secret) {
    check(checks, 'remote_heartbeat', true, 'Удалённый watchdog ещё не настроен.', 'info');
    return;
  }
  if (!endpoint || !secret || secret.length < 32 || secret.length > 256 || /[\r\n]/.test(secret)) {
    check(checks, 'remote_heartbeat', false, 'Удалённый watchdog настроен не полностью.', 'warning');
    return;
  }
  let url;
  try {
    url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/heartbeat' || url.search || url.hash) {
      throw new Error('Invalid endpoint');
    }
  } catch {
    check(checks, 'remote_heartbeat', false, 'Некорректный адрес удалённого watchdog.', 'warning');
    return;
  }
  const status = checks.every(item => item.ok || item.severity === 'info');
  const issueKey = checks.filter(item => !item.ok && item.severity !== 'info').map(item => item.id).sort().join('|');
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + secret,
      },
      body: JSON.stringify({ status, issueKey, version: '1' }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || response.status >= 300 || body?.ok !== true) throw new Error('Heartbeat rejected');
    check(checks, 'remote_heartbeat', true, 'Удалённый Cloudflare watchdog получил контрольный сигнал.');
  } catch {
    check(checks, 'remote_heartbeat', false, 'Не удалось доставить контрольный сигнал в Cloudflare watchdog.', 'warning');
  }
}
function issueKey(checks) {
  return checks.filter(item => !item.ok && item.severity !== 'info').map(item => item.id).sort().join('|');
}
function alertText(checks, recovered = false, test = false) {
  if (test) return '🟢 ParIMBANK Guardian: тест уведомлений успешно доставлен.';
  if (recovered) return '🟢 ParIMBANK Guardian: все контролируемые компоненты восстановлены.';
  const failures = checks.filter(item => !item.ok && item.severity === 'critical');
  const warnings = checks.filter(item => !item.ok && item.severity === 'warning');
  const lines = ['🟠 ParIMBANK Guardian: обнаружены проблемы.'];
  for (const item of failures) lines.push('• ' + item.detail);
  for (const item of warnings) lines.push('• Внимание: ' + item.detail);
  return lines.join('\n').slice(0, 3900);
}
export async function runGuardian({
  env = process.env,
  fetchImpl = fetch,
  now = Date.now(),
  testAlert = false,
  logger = console,
} = {}) {
  const stateFile = env.GUARDIAN_STATE_FILE || path.join(homedir(), '.config/parimbank/guardian-state.json');
  const previous = await readState(stateFile);
  const { checks, backupVerification, usbVerification } = await runChecks({ env, fetchImpl, now, previous });
  await sendRemoteHeartbeat({ env, fetchImpl, now, checks });
  const failures = checks.filter(item => !item.ok && item.severity !== 'info');
  const key = issueKey(checks);
  const previousAlertedKey = previous.lastAlertedIssueKey || '';
  const recovered = Boolean(previousAlertedKey) && !key;
  const shouldNotify = testAlert || (Boolean(key) && key !== previousAlertedKey) || recovered;
  let notified = false;
  if (shouldNotify) {
    const chatId = env.GUARDIAN_TELEGRAM_CHAT_ID?.trim();
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    if (!chatId || !token) {
      logger.warn('Guardian: Telegram-уведомления не настроены; добавьте GUARDIAN_TELEGRAM_CHAT_ID.');
    } else {
      try {
        await telegramApi(fetchImpl, token, 'sendMessage', {
          chat_id: chatId,
          text: alertText(checks, recovered, testAlert),
          disable_web_page_preview: true,
        });
        notified = true;
      } catch {
        logger.error('Guardian: не удалось доставить Telegram-уведомление.');
      }
    }
  }
  const lastAlertedIssueKey = testAlert
    ? previousAlertedKey
    : notified
      ? key
      : previousAlertedKey;
  await writeState(stateFile, {
    issueKey: key,
    lastAlertedIssueKey,
    checkedAt: new Date(now).toISOString(),
    lastNotifiedAt: notified ? new Date(now).toISOString() : previous.lastNotifiedAt || null,
    backupVerification,
    usbVerification,
  });
  for (const item of checks) {
    const prefix = item.ok ? 'PASS' : item.severity === 'warning' ? 'WARN' : item.severity === 'info' ? 'INFO' : 'FAIL';
    logger.log(prefix + ' ' + item.id + ': ' + item.detail);
  }
  logger.log(failures.length ? 'GUARDIAN: ' + failures.length + ' проблем.' : 'GUARDIAN: все обязательные проверки пройдены.');
  if (shouldNotify && !notified && env.GUARDIAN_TELEGRAM_CHAT_ID) failures.push({ id: 'alert_delivery', ok: false, detail: 'Telegram-уведомление не доставлено.' });
  return { ok: failures.length === 0, checks, notified, issueKey: key };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const testAlert = process.argv.slice(2).includes('--test-alert');
  if (process.argv.slice(2).some(arg => arg !== '--test-alert')) {
    console.error('Допустим только аргумент --test-alert.');
    process.exitCode = 2;
  } else {
    runGuardian({ testAlert }).then(result => { if (!result.ok) process.exitCode = 1; }).catch(() => {
      console.error('Guardian завершился с ошибкой. Проверьте защищённые настройки и локальную конфигурацию.');
      process.exitCode = 1;
    });
  }
}
