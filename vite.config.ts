import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { sites } from "./scripts/vite/sites-vite-plugin";
import { connectorPreview } from "./scripts/vite/connector-preview-plugin.mjs";

const D1_DATABASE_ID =
  process.env.PARIMBA_D1_DATABASE_ID || "00000000-0000-4000-8000-000000000000";
const D1_DATABASE_NAME =
  process.env.PARIMBA_D1_DATABASE_NAME || "site-creator-d1";
const { d1, r2 } = hostingConfig;

// Cloudflare's `cf previews deploy` sets this flag for the delegated Vite build.
// Preview Build Output cannot contain Worker triggers; keep cron triggers in production.
const isCloudflarePreviewBuild =
  process.env.CLOUDFLARE_PREVIEW_BUILD === "true";

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

export default defineConfig(async ({ command }) => {
  configureToolEnvironment(process.cwd());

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
        config: (loadedConfig) => ({
          ...loadedConfig,
          worker: {
            ...loadedConfig.worker,
            name: "parimbank",
            entrypoint: "./worker/index.ts",
            compatibilityDate: "2026-05-15",
            compatibilityFlags: ["nodejs_compat"],
            ...(isCloudflarePreviewBuild
              ? {}
              : { triggers: [{ type: "scheduled", schedule: "* * * * *" }] }),
            env: {
              ...loadedConfig.worker.env,
              TELEGRAM_BOT_USERNAME: {
                type: "text",
                value: "parimbank_bot",
              },
              AUTH_LOGIN_LIMITER: {
                type: "rate-limit",
                namespace: "2026120201",
                simple: { limit: 10, period: 60 },
              },
              ...(d1
                ? {
                    [d1]: {
                      type: "d1",
                      name: D1_DATABASE_NAME,
                      id: D1_DATABASE_ID,
                    },
                  }
                : {}),
              ...(r2
                ? {
                    [r2]: {
                      type: "r2",
                      name: "site-creator-r2",
                    },
                  }
                : {}),
            },
          },
        }),
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    entrypoint: "./scripts/connector-preview/worker.mjs",
                    compatibilityDate: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});
