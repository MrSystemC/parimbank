import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

function run(args, { allowFailure = false } = {}) {
  console.log("\n$ npm " + args.join(" "));
  const result = spawnSync("npm", args, { stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error("npm command failed with exit code " + result.status);
  }
  return result.status;
}

run([
  "install", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000", "--save-exact",
  "next@16.5.1", "react@19.3.1", "react-dom@19.3.1",
  "react-server-dom-webpack@19.3.1", "zod@4.6.7"
]);

run([
  "install", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000", "--save-dev", "--save-exact",
  "@cloudflare/vite-plugin@1.72.1", "@types/react@19.3.3",
  "@types/react-dom@19.3.0", "@vitejs/plugin-rsc@0.5.41",
  "drizzle-kit@0.31.11", "eslint-config-next@16.5.1",
  "vinext@1.4.8", "vite@8.4.2", "wrangler@4.172.1"
]);

const protocolPath = "scripts/connector-preview/protocol.mjs";
const protocol = readFileSync(protocolPath, "utf8");
writeFileSync(protocolPath, protocol.replaceAll(
  "z.record(z.unknown())",
  "z.record(z.string(), z.unknown())"
));

run([
  "audit", "fix", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000"
], { allowFailure: true });

const audit = spawnSync("npm", [
  "audit", "--json", "--fetch-retries=0", "--fetch-timeout=30000"
], { encoding: "utf8", env: process.env });
if (audit.error) throw audit.error;
writeFileSync("audit.json", audit.stdout || "{}");
const report = JSON.parse(audit.stdout || "{}");
console.log("AUDIT_SUMMARY=" + JSON.stringify({
  metadata: report.metadata?.vulnerabilities,
  packages: Object.entries(report.vulnerabilities || {}).map(([name, item]) => ({
    name, severity: item.severity, isDirect: item.isDirect, fixAvailable: item.fixAvailable
  }))
}));
