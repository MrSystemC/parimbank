import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { sites } from "./scripts/vite/sites-vite-plugin";
import { connectorPreview } from "./scripts/vite/connector-preview-plugin.mjs";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

// Cloudflare Workers Builds supplies the production D1 identifier at build time.
// Local development deliberately keeps the placeholder and uses Wrangler's local D1.
const D1_DATABASE_ID =
  process.env.PARIMBA_D1_DATABASE_ID || SITE_CREATOR_PLACEHOLDER_DATABASE_ID;
const D1_DATABASE_NAME =
  process.env.PARIMBA_D1_DATABASE_NAME || "site-creator-d1";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

const localBindingConfig = {
  name: "parimbank",
  main: "./worker/index.ts",
  vars: { TELEGRAM_BOT_USERNAME: "parimbank_bot" },
  // Production runtime variables are managed in the Cloudflare dashboard.
  // Preserve them when Wrangler publishes the next Worker version.
  keep_vars: true,
  compatibility_flags: ["nodejs_compat"],
  // The scheduler checks due automation and drains the city queue in bounded batches.
  triggers: { crons: ["* * * * *"] },
  // Approximate per-Cloudflare-location throttle for expensive password checks.
  ratelimits: [
    {
      name: "AUTH_LOGIN_LIMITER",
      namespace_id: "2026120201",
      simple: { limit: 10, period: 60 as const },
    },
  ],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: D1_DATABASE_NAME,
          database_id: D1_DATABASE_ID,
          migrations_dir: "drizzle",
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command }) => {
  configureToolEnvironment(process.cwd());

  // Vite plugin v2 consumes Wrangler configuration files. Generate the same
  // per-command config that was previously passed as an inline object.
  const cloudflareWorkerConfig = {
    ...localBindingConfig,
    ...(command === "serve"
      ? {
          services: [
            {
              binding: "CONNECTORS",
              service: "sites-connector-preview",
              entrypoint: "ConnectorPreview",
            },
          ],
        }
      : {}),
  };
  const cloudflareConfigPath = resolve(
    process.cwd(),
    ".wrangler/generated-vite-worker.jsonc",
  );
  mkdirSync(dirname(cloudflareConfigPath), { recursive: true });
  writeFileSync(
    cloudflareConfigPath,
    JSON.stringify(cloudflareWorkerConfig, null, 2) + "\\n",
  );

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      ...(managedLinux
        ? { host: "0.0.0.0", allowedHosts: ["terminal.local"] }
        : {}),
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      vinext(),
      sites({ mockAuth: false }),
      connectorPreview(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        configPath: cloudflareConfigPath,
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    main: "./scripts/connector-preview/worker.mjs",
                    compatibility_date: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});
