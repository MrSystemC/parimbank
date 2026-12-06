#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${HOME}/.config/parimbank/backup.env"

if [[ ! -f "$CONFIG" ]]; then
  echo "Не найден $CONFIG; USB-синхронизация пропущена." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$CONFIG"
set +a

if [[ -z "${PARIMBANK_BACKUP_PASSPHRASE:-}" ]]; then
  echo "В backup.env не задан PARIMBANK_BACKUP_PASSPHRASE." >&2
  exit 1
fi

USB_DIR="${PARIMBANK_USB_BACKUP_DIR:-}"
if [[ -z "$USB_DIR" ]]; then
  echo "USB не настроен: задайте PARIMBANK_USB_BACKUP_DIR после подключения флешки. Локальная копия сохранена."
  exit 0
fi

MARKER="$USB_DIR/.parimbank-usb-backup"
if [[ ! -d "$USB_DIR" || ! -f "$MARKER" || -L "$MARKER" ]]; then
  echo "USB-носитель не подключён или маркер $MARKER отсутствует. Копирование пропущено."
  exit 0
fi

BACKUP_DIR="${PARIMBANK_BACKUP_DIR:-$HOME/ParIMBANK-backups}"
shopt -s nullglob
archives=("$BACKUP_DIR"/parimbank-production-*.pbbackup)
shopt -u nullglob
if (( ${#archives[@]} == 0 )); then
  echo "Локальные архивы не найдены; USB-синхронизация пропущена."
  exit 0
fi

# Archive filenames contain sortable UTC timestamps.
latest=""
for candidate in "${archives[@]}"; do
  name="${candidate##*/}"
  if [[ -z "$latest" || "$name" > "${latest##*/}" ]]; then latest="$candidate"; fi
done
manifest="$latest.json"
if [[ ! -f "$manifest" ]]; then
  echo "У архива отсутствует манифест: $manifest" >&2
  exit 1
fi

cd "$ROOT"
node scripts/backup-manager.mjs verify "$latest"

base="${latest##*/}"
if [[ -f "$USB_DIR/$base" && -f "$USB_DIR/$base.json" ]] &&
   cmp -s -- "$latest" "$USB_DIR/$base" &&
   cmp -s -- "$manifest" "$USB_DIR/$base.json"; then
  node scripts/backup-manager.mjs verify "$USB_DIR/$base"
  echo "USB уже содержит актуальную проверенную копию: $base"
  exit 0
fi

tmpdir="$(mktemp -d "$USB_DIR/.parimbank-copy.XXXXXX")"
cleanup() { rm -rf -- "$tmpdir"; }
trap cleanup EXIT

cp -- "$latest" "$tmpdir/$base"
cp -- "$manifest" "$tmpdir/$base.json"
node scripts/backup-manager.mjs verify "$tmpdir/$base"

# Move only after the temporary pair has passed cryptographic verification.
mv -f -- "$tmpdir/$base" "$USB_DIR/$base"
mv -f -- "$tmpdir/$base.json" "$USB_DIR/$base.json"
node scripts/backup-manager.mjs verify "$USB_DIR/$base"

echo "PASS: архив и манифест скопированы на USB и повторно проверены: $base"
echo "Старые USB-копии не удалялись."
