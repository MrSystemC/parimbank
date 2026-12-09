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

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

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
        config: (loadedConfig) => ({
          ...loadedConfig,
          worker: {
            ...loadedConfig.worker,
            name: "parimbank",
            entrypoint: "./worker/index.ts",
            compatibilityDate: "2026-05-15",
            compatibilityFlags: ["nodejs_compat"],
            triggers: [{ type: "scheduled", schedule: "* * * * *" }],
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
