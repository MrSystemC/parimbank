import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = [
  'scripts/backup-daily.sh',
  'scripts/backup-usb-sync.sh',
  'scripts/install-backup-cron.sh',
];

for (const relative of scripts) {
  const result = spawnSync('bash', ['-n', path.join(root, relative)], { encoding: 'utf8' });
  assert.equal(result.error, undefined, `bash must be installed to validate ${relative}`);
  assert.equal(result.status, 0, `${relative} must have valid Bash syntax: ${result.stderr}`);
}

const usb = await readFile(path.join(root, 'scripts/backup-usb-sync.sh'), 'utf8');
assert.match(usb, /\.parimbank-usb-backup/, 'USB sync must require an explicit mount marker');
assert.match(usb, /backup-manager\.mjs verify/, 'USB sync must cryptographically verify source and destination');
assert.match(usb, /cmp -s/, 'USB sync should avoid recopying an unchanged archive');
assert.doesNotMatch(usb, /rm\s+-rf\s+--\s+"\$USB_DIR/, 'USB sync must never prune the USB backup directory');

const daily = await readFile(path.join(root, 'scripts/backup-daily.sh'), 'utf8');
assert.match(daily, /backup-manager\.mjs backup/, 'Daily job must create a local encrypted backup');
assert.match(daily, /backup-usb-sync\.sh/, 'Daily job must attempt USB sync after local backup');

const installer = await readFile(path.join(root, 'scripts/install-backup-cron.sh'), 'utf8');
assert.match(installer, /0 3 \* \* \*/, 'Daily backup must be scheduled at 03:00');
assert.match(installer, /\*\/30 \* \* \* \*/, 'USB sync must poll every 30 minutes');
assert.match(installer, /crontab -l/, 'Cron installer must preserve existing user cron jobs');

console.log('PASS backup automation: Bash syntax, explicit USB marker, cryptographic copy verification, no USB pruning, daily schedule and 30-minute USB polling');
