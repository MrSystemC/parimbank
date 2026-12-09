# Staging ticket number fix

This branch deploys only to `parimbank-stg-miniapp` through the isolated Cloudflare Workers Builds trigger.

The staging config keeps:
- `BOT_ENABLED=true` for the dedicated Stage bot only;
- `SITE_URL=https://parimbank-stg-bridge.mr-systemc.workers.dev`;
- the existing Mini App assets directory;
- no Production Worker name, Production D1 binding, or Production credentials.

The ticket formatter accepts primitive numbers/strings and known structured ticket fields. Unknown object shapes render as an em dash rather than `[object Object]`.
