# Зашифрованные резервные копии ParIMBANK: локально + Cloudflare R2

Резервирование запускается с Android/Termux или Debian. Production Worker и его D1 bindings не меняются.

## Android: Termux + Debian (proot-distro)

Если команды выполняются из Debian внутри Termux и приглашение выглядит как `root@localhost`, домашний каталог `~` — это `/root`, а не каталог проекта. Поэтому сначала перейдите в корень репозитория:

```bash
cd /data/data/com.termux/files/home/ParIMBA-production-src
pwd
test -f package.json && echo "Корень проекта найден"
```

Локальный файл конфигурации создавайте отдельно от репозитория, в домашнем каталоге Debian:

```bash
mkdir -p /root/.config/parimbank
chmod 700 /root/.config/parimbank
nano /root/.config/parimbank/backup.env
chmod 600 /root/.config/parimbank/backup.env
```

Перед командами резервирования, находясь в корне проекта, загружайте переменные так:

```bash
set -a
. /root/.config/parimbank/backup.env
set +a
npm run backup:r2-check
```

Не запускайте `npm run backup:r2-check` из `/root`: там нет корневого `package.json`. Если репозиторий перенесён, используйте фактический каталог, в котором одновременно находятся корневые `package.json` и `scripts/backup-manager.mjs`.

## 1. Локальная конфигурация

Создайте приватный файл:

```bash
mkdir -p "$HOME/.config/parimbank"
chmod 700 "$HOME/.config/parimbank"
nano "$HOME/.config/parimbank/backup.env"
```

Заполните его реальными значениями локально, не добавляя файл в Git:

```bash
PARIMBANK_BACKUP_PASSPHRASE='ДЛИННАЯ_СЛУЧАЙНАЯ_ФРАЗА_НЕ_МЕНЕЕ_24_СИМВОЛОВ'
PARIMBANK_D1_DATABASE_NAME='parimbank-production'
PARIMBANK_D1_DATABASE_ID='UUID_PRODUCTION_D1'
CLOUDFLARE_API_TOKEN='D1_API_TOKEN_С_ПРАВОМ_D1_EDIT'
PARIMBANK_R2_BUCKET='parimbank-backups'
PARIMBANK_R2_PREFIX='parimbank/production'
PARIMBANK_R2_API_TOKEN='ОТДЕЛЬНЫЙ_R2_API_TOKEN'
```

Затем:

```bash
chmod 600 "$HOME/.config/parimbank/backup.env"
```

Парольная фраза должна быть сохранена отдельно от архива. Не отправляйте её в чат и не добавляйте в Git. Без неё архив восстановить невозможно.

## 2. Права токенов

Используйте два отдельных Cloudflare API token:
- D1 token: Account / D1 / Edit.
- R2 token: Account / Workers R2 Storage / Edit и Read, ограниченный bucket `parimbank-backups`.

R2 bucket должен оставаться закрытым: Public Access = Disabled. Для резервирования не нужны публичный URL, S3-ключи или R2 binding в основном Worker.

## 3. Проверка R2 без доступа к D1

Из корня репозитория:

```bash
set -a
source "$HOME/.config/parimbank/backup.env"
set +a
npm run backup:r2-check
```

Проверка создаёт временный случайный объект в `parimbank/healthcheck/`, загружает его, скачивает обратно, сравнивает байты и удаляет. Она не экспортирует D1 и не читает существующие архивы.

## 4. Создание резервной копии

```bash
set -a
source "$HOME/.config/parimbank/backup.env"
set +a
npm run backup
```

Менеджер:
1. Проверяет, что источник — именно Production D1 `parimbank-production`.
2. Экспортирует SQL через Wrangler.
3. Сжимает и шифрует архив AES-256-GCM с ключом, полученным через scrypt.
4. Сохраняет локальный архив и JSON-манифест.
5. Загружает оба файла в закрытый R2 bucket.
6. Скачивает оба объекта обратно, проверяет SHA-256, манифест и расшифровку.
7. Только после успешной проверки выполняет локальную ротацию архивов старше 30 дней.

Если R2 загрузка не удалась, локальная копия остаётся на устройстве, а команда возвращает ошибку. Старые локальные архивы в этом случае не удаляются.

## 5. Команды

```bash
npm run backup:r2-check
npm run backup
npm run backup:list
npm run backup:verify -- "$HOME/ParIMBANK-backups/ИМЯ.pbbackup"
npm run backup:inspect -- "$HOME/ParIMBANK-backups/ИМЯ.pbbackup"
```

Проверка архива не равна тестовому восстановлению. Перед тем как считать аварийное восстановление подтверждённым, выполните restore в отдельную пустую тестовую D1. Никогда не восстанавливайте архив поверх Production.

## 6. Формат хранения в R2

`parimbank/production/parimbank-production-YYYYMMDDTHHMMSSZ.pbbackup`

`parimbank/production/parimbank-production-YYYYMMDDTHHMMSSZ.pbbackup.json`

В R2 отправляются только зашифрованный архив и его метаданные. Исходный SQL не загружается.
