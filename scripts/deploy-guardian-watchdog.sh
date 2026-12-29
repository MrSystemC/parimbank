#!/usr/bin/env bash
set -euo pipefail
umask 077
case " ${NODE_OPTIONS:-} " in *" --dns-result-order=ipv4first "*) ;; *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first" ;; esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_CONFIG="${HOME}/.config/parimbank/backup.env"
TELEGRAM_CONFIG="${HOME}/.config/parimbank/telegram-webhook.env"
DEPLOY_CONFIG="${HOME}/.config/parimbank/guardian-deploy.env"
WORKER_CONFIG="$ROOT/guardian-worker/wrangler.jsonc"
WORKER_URL="https://parimbank-guardian-watchdog.mr-systemc.workers.dev"
WORKER_HEARTBEAT_URL="$WORKER_URL/heartbeat"

for file in "$BACKUP_CONFIG" "$TELEGRAM_CONFIG"; do
  if [[ ! -f "$file" ]]; then
    echo "Не найден $file. Сначала настройте Backup Manager и Telegram webhook." >&2
    exit 1
  fi
done

set -a
# shellcheck disable=SC1090
source "$BACKUP_CONFIG"
# shellcheck disable=SC1090
source "$TELEGRAM_CONFIG"
set +a

if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || ! "$TELEGRAM_BOT_TOKEN" =~ ^[0-9]{5,20}:[A-Za-z0-9_-]{20,200}$ ]]; then
  echo "В telegram-webhook.env отсутствует корректный TELEGRAM_BOT_TOKEN." >&2
  exit 1
fi
BACKUP_CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:-}"
if [[ -z "$BACKUP_CLOUDFLARE_API_TOKEN" ]]; then
  echo "В backup.env отсутствует CLOUDFLARE_API_TOKEN." >&2
  exit 1
fi

# Keep the existing backup/R2 token untouched. Guardian deployment uses a dedicated,
# narrowly scoped Cloudflare token stored in a separate root-only file.
if [[ -f "$DEPLOY_CONFIG" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$DEPLOY_CONFIG"
  set +a
fi
if [[ -z "${GUARDIAN_CLOUDFLARE_API_TOKEN:-}" ]]; then
  read -r -s -p "Введите отдельный Cloudflare token для Guardian (Workers Scripts Edit, D1 Read): " GUARDIAN_CLOUDFLARE_API_TOKEN
  echo
  if [[ -z "$GUARDIAN_CLOUDFLARE_API_TOKEN" ]]; then
    echo "Токен Guardian не задан." >&2
    exit 1
  fi
  install -d -m 700 "$(dirname "$DEPLOY_CONFIG")"
  printf 'GUARDIAN_CLOUDFLARE_API_TOKEN=%q\n' "$GUARDIAN_CLOUDFLARE_API_TOKEN" > "$DEPLOY_CONFIG"
  chmod 600 "$DEPLOY_CONFIG"
fi
if [[ "${#GUARDIAN_CLOUDFLARE_API_TOKEN}" -lt 20 ]]; then
  echo "Токен Guardian имеет подозрительно короткий формат." >&2
  exit 1
fi

if [[ -z "${GUARDIAN_TELEGRAM_CHAT_ID:-}" ]]; then
  read -r -p "Введите числовой Telegram ID, уже привязанный на сайте: " GUARDIAN_TELEGRAM_CHAT_ID
fi
if [[ ! "$GUARDIAN_TELEGRAM_CHAT_ID" =~ ^[1-9][0-9]{0,15}$ ]] ||
   ! node -e "process.exit(BigInt(process.argv[1]) <= 4503599627370495n ? 0 : 1)" "$GUARDIAN_TELEGRAM_CHAT_ID"; then
  echo "Telegram ID должен быть числовым и находиться в допустимом диапазоне." >&2
  exit 1
fi

if [[ -z "${GUARDIAN_REMOTE_SECRET:-}" ]]; then
  GUARDIAN_REMOTE_SECRET="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")"
fi
if [[ ! "$GUARDIAN_REMOTE_SECRET" =~ ^[A-Za-z0-9_-]{32,256}$ ]]; then
  echo "GUARDIAN_REMOTE_SECRET имеет неверный формат." >&2
  exit 1
fi

set_local_value() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  grep -v "^${key}=" "$TELEGRAM_CONFIG" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  cat "$tmp" > "$TELEGRAM_CONFIG"
  rm -f "$tmp"
}
set_local_value "GUARDIAN_TELEGRAM_CHAT_ID" "$GUARDIAN_TELEGRAM_CHAT_ID"
set_local_value "GUARDIAN_REMOTE_SECRET" "$GUARDIAN_REMOTE_SECRET"
set_local_value "GUARDIAN_REMOTE_URL" "$WORKER_HEARTBEAT_URL"
chmod 600 "$TELEGRAM_CONFIG"

secret_file="$(mktemp)"
trap 'rm -f "$secret_file"' EXIT
printf '{"GUARDIAN_REMOTE_SECRET":"%s","TELEGRAM_BOT_TOKEN":"%s","GUARDIAN_TELEGRAM_CHAT_ID":"%s"}\n' \
  "$GUARDIAN_REMOTE_SECRET" "$TELEGRAM_BOT_TOKEN" "$GUARDIAN_TELEGRAM_CHAT_ID" > "$secret_file"
chmod 600 "$secret_file"

cd "$ROOT"
export CLOUDFLARE_API_TOKEN="$GUARDIAN_CLOUDFLARE_API_TOKEN"
echo "1/6 Обновление защищённых секретов Cloudflare..."
npx wrangler secret bulk "$secret_file" --config "$WORKER_CONFIG"

echo "2/6 Публикация удалённого watchdog с расписанием каждые 5 минут..."
npx wrangler deploy --config "$WORKER_CONFIG"

echo "3/6 Проверка доступности удалённого Worker..."
curl -4 -fsS "$WORKER_URL/health"
echo

# Restore the original backup token for all existing backup and local Guardian jobs.
export CLOUDFLARE_API_TOKEN="$BACKUP_CLOUDFLARE_API_TOKEN"
unset GUARDIAN_CLOUDFLARE_API_TOKEN

echo "4/6 Проверка и установка расписания ежедневных резервных копий..."
bash scripts/install-backup-cron.sh

echo "5/6 Установка локального Guardian в cron..."
bash scripts/install-guardian-cron.sh

echo "6/6 Тест Telegram-уведомления и полного набора локальных проверок..."
node --env-file="$BACKUP_CONFIG" --env-file="$TELEGRAM_CONFIG" scripts/guardian.mjs --test-alert

echo
echo "PARIMBANK REMOTE GUARDIAN INSTALLED"
echo "Удалённый watchdog проверяет отсутствие heartbeat каждые 5 минут."
echo "Тревога об отключении Android отправляется после 15 минут без сигнала."
