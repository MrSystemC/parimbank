import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

function run(args, { allowFailure = false } = {}) {
  console.log("\n$ npm " + args.join(" "));
  const result = spawnSync("npm", args, { stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error("npm command failed with exit code " + result.status);
  }
  return result.status;
}

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
packageJson.overrides = {
  ...(packageJson.overrides || {}),
  miniflare: { ...(packageJson.overrides?.miniflare || {}), sharp: "0.35.6" },
  esbuild: "0.28.2",
  fflate: "0.7.5",
  satori: "0.33.5"
};
writeFileSync("package.json", JSON.stringify(packageJson, null, 2) + "\n");

run([
  "install", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000", "--save-exact",
  "next@16.5.1", "react@19.3.1", "react-dom@19.3.1",
  "react-server-dom-webpack@19.3.1", "zod@4.6.7"
]);

run([
  "install", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000", "--save-dev", "--save-exact",
  "@cloudflare/vite-plugin@2.0.1", "@types/react@19.3.3",
  "@types/react-dom@19.3.0", "@vitejs/plugin-rsc@0.5.41",
  "drizzle-kit@0.31.11", "eslint-config-next@16.5.1",
  "vinext@1.4.8", "vite@8.4.2", "wrangler@4.172.0"
]);

const protocolPath = "scripts/connector-preview/protocol.mjs";
const protocol = readFileSync(protocolPath, "utf8");
writeFileSync(protocolPath, protocol.replaceAll(
  "z.record(z.unknown())",
  "z.record(z.string(), z.unknown())"
));

run([
  "update", "--package-lock-only", "--ignore-scripts", "--no-fund",
  "--fetch-retries=0", "--fetch-timeout=30000",
  "@babel/core", "@typescript-eslint/eslint-plugin", "@typescript-eslint/parser",
  "@typescript-eslint/type-utils", "@typescript-eslint/typescript-estree",
  "@typescript-eslint/utils", "baseline-browser-mapping", "brace-expansion",
  "browserslist", "cross-spawn", "fast-uri", "js-yaml", "minimatch",
  "terser", "typescript-eslint"
]);

run(["ci", "--no-fund", "--fetch-retries=0", "--fetch-timeout=30000"]);

const audit = spawnSync("npm", [
  "audit", "--json", "--fetch-retries=0", "--fetch-timeout=30000"
], { encoding: "utf8", env: process.env });
if (audit.error) throw audit.error;
writeFileSync("audit.json", audit.stdout || "{}");
const report = JSON.parse(audit.stdout || "{}");
console.log("AUDIT_METADATA=" + JSON.stringify(report.metadata?.vulnerabilities || {}));
for (const [name, item] of Object.entries(report.vulnerabilities || {})) {
  console.log("AUDIT_PACKAGE=" + JSON.stringify({
    name, severity: item.severity, isDirect: item.isDirect, fixAvailable: item.fixAvailable
  }));
}

function emitCompressedBase64Chunks(label, path) {
  const encoded = gzipSync(readFileSync(path), { level: 9 }).toString("base64");
  console.log(label + "_GZIP_BEGIN");
  for (let offset = 0, index = 0; offset < encoded.length; offset += 1500, index += 1) {
    console.log(label + "_GZIP_CHUNK_" + String(index).padStart(4, "0") + ":" + encoded.slice(offset, offset + 1500));
  }
  console.log(label + "_GZIP_END");
}
emitCompressedBase64Chunks("PACKAGE_JSON", "package.json");
emitCompressedBase64Chunks("PACKAGE_LOCK", "package-lock.json");
