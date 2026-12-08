# ParIMBANK isolated Telegram Worker staging preview

This branch exists only to produce an isolated staging Worker for visual and routing checks.

Safety constraints:
- The staging Worker is named `parimbank-ci-validation`.
- `BOT_ENABLED=false`.
- No Telegram bot token, webhook secret, bridge secret, Mini App session secret, or Production D1 binding is configured on this Worker.
- Production Worker `parimbank-telegram-webhook` is not targeted by this build.
- This branch is not intended to be merged into `main`.

The build runs dependency audit, unit tests, Miniflare workerd runtime smoke tests, and a dry-run build before deploying only to the staging Worker.
