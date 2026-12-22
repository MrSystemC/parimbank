#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_CONFIG="\${HOME}/.config/parimbank/backup.env"
TELEGRAM_CONFIG="\${HOME}/.config/parimbank/telegram-webhook.env"
BACKUP_DIR="\${PARIMBANK_BACKUP_DIR:-\${HOME}/ParIMBANK-backups}"

for file in "$BACKUP_CONFIG" "$TELEGRAM_CONFIG"; do
  if [[ ! -f "$file" ]]; then
    echo "Не найден $file. Сначала настройте Backup Manager и Telegram webhook." >&2
    exit 1
  fi
done

set -a
# shellcheck disable=SC1090
source "$BACKUP_CONFIG"
set +a
BACKUP_DIR="${PARIMBANK_BACKUP_DIR:-${HOME}/ParIMBANK-backups}"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js не найден." >&2
  exit 1
fi
if ! command -v crontab >/dev/null 2>&1; then
  echo "crontab не найден. Установите cron в Debian: apt update && apt install -y cron" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
NODE_BIN="$(command -v node)"
printf -v ROOT_Q '%q' "$ROOT"
printf -v BACKUP_DIR_Q '%q' "$BACKUP_DIR"
printf -v NODE_Q '%q' "$NODE_BIN"
printf -v BACKUP_CONFIG_Q '%q' "$BACKUP_CONFIG"
printf -v TELEGRAM_CONFIG_Q '%q' "$TELEGRAM_CONFIG"

guardian="*/5 * * * * cd $ROOT_Q && $NODE_Q --env-file=$BACKUP_CONFIG_Q --env-file=$TELEGRAM_CONFIG_Q $ROOT_Q/scripts/guardian.mjs >> $BACKUP_DIR_Q/guardian.log 2>&1 # PARIMBANK_GUARDIAN"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
(crontab -l 2>/dev/null || true) | grep -v '# PARIMBANK_GUARDIAN' > "$tmp" || true
printf '%s\n' "$guardian" >> "$tmp"
crontab "$tmp"

echo "ParIMBANK Guardian установлен:"
echo "- Проверка Telegram Worker, Telegram API и привязки к Production: каждые 5 минут."
echo "- Проверка целостности и свежести локальной D1-копии."
echo "- Проверка USB-копии, если носитель настроен."
echo "- Контроль ежедневного backup cron."
echo "Лог: $BACKUP_DIR/guardian.log"
echo
echo "Укажите GUARDIAN_TELEGRAM_CHAT_ID в telegram-webhook.env, затем выполните тест уведомления."
echo "Проверить расписание: crontab -l"
