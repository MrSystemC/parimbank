import {
  readFileSync, writeFileSync, existsSync, chmodSync, renameSync, unlinkSync
} from "node:fs";
import { randomBytes } from "node:crypto";

const DIR = "/root/.config/parimbank";
const ACCOUNT = "409f5ba2fb11055274f5b502cb23cf7b";
const SITE = "https://parimbank.mr-systemc.workers.dev";
const BOT = "https://parimbank-telegram-webhook.mr-systemc.workers.dev";
const PENDING = `${DIR}/production-bridge.pending`;
const FINAL = `${DIR}/production-bridge.secret`;
const ENV = `${DIR}/telegram-webhook.env`;
const TOKEN_FILE = `${DIR}/guardian-deploy.env`;

function envValue(file, key) {
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8").split(/\r?\n/)
    .find(x => x.startsWith(`${key}=`));
  if (!line) return "";
  let value = line.slice(key.length + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  return value;
}

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, content, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

async function main() {
  const token = envValue(TOKEN_FILE, "GUARDIAN_CLOUDFLARE_API_TOKEN");
  const telegramId = envValue(ENV, "GUARDIAN_TELEGRAM_CHAT_ID");
  if (token.length < 20) throw new Error("Dedicated Guardian Cloudflare token missing");
  if (!/^\d{5,20}$/.test(telegramId)) throw new Error("GUARDIAN_TELEGRAM_CHAT_ID missing or invalid");

  const oldSecret = existsSync(FINAL)
    ? readFileSync(FINAL, "utf8").trim()
    : envValue(ENV, "TELEGRAM_BRIDGE_SECRET");
  let secret = existsSync(PENDING)
    ? readFileSync(PENDING, "utf8").trim()
    : randomBytes(32).toString("base64url");

  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret))
    throw new Error("Pending bridge secret has invalid format");
  atomicWrite(PENDING, secret + "\n");

  async function setSecret(worker) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${worker}/secrets`;
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        name: "TELEGRAM_BRIDGE_SECRET",
        text: secret,
        type: "secret_text"
      }),
      signal: AbortSignal.timeout(25000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true)
      throw new Error(`Cloudflare secret update failed for ${worker}: HTTP ${response.status}; ${(data.errors || []).map(x => x.message).join("; ")}`);
    console.log(`PASS secret updated: ${worker}`);
  }

  console.log("1/5 Updating bridge secrets in both Workers...");
  await setSecret("parimbank");
  await setSecret("parimbank-telegram-webhook");

  console.log("2/5 Verifying the Production bridge...");
  let linked = false;
  let lastStatus = 0;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const response = await fetch(`${SITE}/api/telegram/bridge`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        kind: "status",
        telegramId,
        chatType: "private"
      }),
      signal: AbortSignal.timeout(15000)
    });
    lastStatus = response.status;
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.linked === true) {
      linked = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!linked) throw new Error(`New bridge secret did not verify the existing Telegram link; HTTP ${lastStatus}`);
  console.log("PASS existing Production Telegram link");

  console.log("3/5 Verifying Telegram Worker health...");
  const healthResponse = await fetch(`${BOT}/health`, {
    signal: AbortSignal.timeout(15000)
  });
  const health = await healthResponse.json().catch(() => ({}));
  if (!healthResponse.ok || health.ok !== true || health.enabled !== true)
    throw new Error(`Telegram Worker health failed: HTTP ${healthResponse.status}`);
  console.log("PASS Telegram Worker healthy");

  console.log("4/5 Verifying previous secret rejection...");
  if (oldSecret && oldSecret !== secret) {
    const oldResponse = await fetch(`${SITE}/api/telegram/bridge`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${oldSecret}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        kind: "status",
        telegramId,
        chatType: "private"
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (oldResponse.status !== 401)
      throw new Error(`Previous secret was not rejected; HTTP ${oldResponse.status}`);
    console.log("PASS previous secret rejected");
  } else {
    console.log("INFO previous secret unavailable or unchanged; rejection test skipped");
  }

  console.log("5/5 Saving protected local configuration...");
  atomicWrite(FINAL, secret + "\n");
  const current = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
  const lines = current.split(/\r?\n/)
    .filter(line => line && !line.startsWith("TELEGRAM_BRIDGE_SECRET="));
  lines.push(`TELEGRAM_BRIDGE_SECRET=${secret}`);
  atomicWrite(ENV, lines.join("\n") + "\n");

  const devVars = "/data/data/com.termux/files/home/ParIMBANK-production-src/.dev.vars";
  if (existsSync(devVars)) {
    const content = readFileSync(devVars, "utf8").split(/\r?\n/)
      .filter(line => line && !line.startsWith("TELEGRAM_BRIDGE_SECRET="));
    content.push(`TELEGRAM_BRIDGE_SECRET=${secret}`);
    atomicWrite(devVars, content.join("\n") + "\n");
  }

  if (existsSync(PENDING)) unlinkSync(PENDING);
  console.log("BRIDGE ROTATION SUCCESS");
  console.log("Both Workers synchronized; existing link verified; local secret files updated.");
  console.log("No secret values were printed.");
}

main().catch(error => {
  console.error("ROTATION INCOMPLETE:", error.message);
  console.error("The protected pending secret is retained. Rerun this script to resume safely.");
  process.exitCode = 1;
});
