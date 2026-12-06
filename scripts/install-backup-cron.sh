#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${HOME}/.config/parimbank/backup.env"
if [[ ! -f "$CONFIG" ]]; then
  echo "Не найден $CONFIG. Сначала настройте Backup Manager." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$CONFIG"
set +a
BACKUP_DIR="${PARIMBANK_BACKUP_DIR:-$HOME/ParIMBANK-backups}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

if ! command -v crontab >/dev/null 2>&1; then
  echo "crontab не найден. Установите cron в Debian: apt update && apt install -y cron" >&2
  exit 1
fi

printf -v ROOT_Q '%q' "$ROOT"
printf -v BACKUP_DIR_Q '%q' "$BACKUP_DIR"
daily="0 3 * * * /bin/bash $ROOT_Q/scripts/backup-daily.sh >> $BACKUP_DIR_Q/backup.log 2>&1 # PARIMBANK_DAILY_BACKUP"
usb="*/30 * * * * /bin/bash $ROOT_Q/scripts/backup-usb-sync.sh >> $BACKUP_DIR_Q/usb-sync.log 2>&1 # PARIMBANK_USB_SYNC"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
(crontab -l 2>/dev/null || true) | grep -v '# PARIMBANK_DAILY_BACKUP' | grep -v '# PARIMBANK_USB_SYNC' > "$tmp" || true
printf '%s\n%s\n' "$daily" "$usb" >> "$tmp"
crontab "$tmp"

echo "Расписание ParIMBANK установлено:"
echo "- Ежедневная зашифрованная копия: 03:00 по времени cron/Debian."
echo "- Проверка подключения USB и синхронизация последнего архива: каждые 30 минут."
echo "Логи: $BACKUP_DIR/backup.log и $BACKUP_DIR/usb-sync.log"
echo
echo "Теперь запустите cron в Debian: cron"
echo "Проверить расписание: crontab -l"
echo "Ручной запуск: bash $ROOT/scripts/backup-daily.sh"
