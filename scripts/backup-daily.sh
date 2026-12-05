#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${HOME}/.config/parimbank/backup.env"

if [[ ! -f "$CONFIG" ]]; then
  echo "Не найден $CONFIG. Создайте файл с PARIMBANK_BACKUP_PASSPHRASE и установите chmod 600." >&2
  exit 1
fi

# The passphrase is read locally and never printed or committed.
set -a
# shellcheck disable=SC1090
source "$CONFIG"
set +a

if [[ -z "${PARIMBANK_BACKUP_PASSPHRASE:-}" ]]; then
  echo "В backup.env не задан PARIMBANK_BACKUP_PASSPHRASE." >&2
  exit 1
fi

cd "$ROOT"
exec node scripts/backup-manager.mjs backup
