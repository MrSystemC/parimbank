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

# Android networks may expose broken IPv6 routes; keep cron behavior aligned with the verified interactive setup.
case " ${NODE_OPTIONS:-} " in
  *" --dns-result-order=ipv4first "*) ;;
  *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first" ;;
esac

if [[ -z "${PARIMBANK_BACKUP_PASSPHRASE:-}" ]]; then
  echo "В backup.env не задан PARIMBANK_BACKUP_PASSPHRASE." >&2
  exit 1
fi

cd "$ROOT"
node scripts/backup-manager.mjs backup

# If the USB volume is mounted and explicitly marked, copy the newest
# verified archive and its manifest. A missing USB never fails the local backup.
bash "$ROOT/scripts/backup-usb-sync.sh"
