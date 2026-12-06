import http from "node:http";
import { loadConfig } from "./config.js";
import { createDelphi } from "./delphi.js";
import { createNotifier } from "./telegram.js";
import { loadState, saveState } from "./state.js";
import { fmt } from "./format.js";
import { planMarketAlerts, planResultAlerts, planHealth, planDeadline, digestDue } from "./diff.js";

const cfg = loadConfig();
const delphi = createDelphi(cfg);
const notify = createNotifier({ token: cfg.telegramToken, adminId: cfg.adminId });
let state = loadState(cfg.stateFile);
let lastBeat = Date.now();
let openCount = 0;
let lastLimits = null;
let totalSubmissions = null;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const persist = () => saveState(cfg.stateFile, state);
async function send(alerts) {
  for (const a of alerts) await notify(fmt(a));
}

async function checkMarkets() {
  try {
    const raw = await delphi.markets();
    const plan = planMarketAlerts(state, raw, Date.now());
    state = plan.state;
    openCount = plan.openCount;
    persist();
    await send(plan.alerts);
    log(`markets: ${raw.length} listed, ${openCount} open, ${plan.alerts.length} alert(s)`);
  } catch (e) {
    log(`markets check failed: ${e.message}`);
  }
}

async function checkAccount() {
  if (!cfg.apiKey) {
    log("no DELPHI_API_ACCESS_KEY set: skipping the account checks");
    return;
  }
  let ok = true;
  let reason = "";
  try {
    lastLimits = await delphi.limits();
    const subs = await delphi.submissions();
    totalSubmissions = subs.length;
    const plan = planResultAlerts(state, subs);
    state = plan.state;
    await send(plan.alerts);
    log(`account: ${subs.length} submission(s), ${plan.alerts.length} result alert(s)`);
  } catch (e) {
    ok = false;
    reason = e.message;
    log(`account check failed: ${e.message}`);
  }
  const h = planHealth(state, ok, reason);
  state = h.state;
  persist();
  await send(h.alerts);
}

async function housekeeping() {
  const now = Date.now();
  const d = planDeadline(state, now);
  state = d.state;
  const day = digestDue(state, now);
  const alerts = [...d.alerts];
  if (day) {
    state = { ...state, digestDay: day };
    alerts.push({ type: "digest", open: openCount, left: lastLimits?.submitsLeftThisHour, total: totalSubmissions });
  }
  persist();
  await send(alerts);
}

// A tiny health endpoint for Docker. It reports only that the loop is alive.
http
  .createServer((req, res) => {
    const alive = Date.now() - lastBeat < 20 * 60_000;
    res.writeHead(alive && req.url === "/health" ? 200 : 503, { "Content-Type": "text/plain" });
    res.end(alive ? "ok" : "stale");
  })
  .listen(cfg.healthPort, "127.0.0.1");

log(`Lantern watcher ${cfg.version} starting (telegram ${cfg.telegramToken && cfg.adminId ? "on" : "OFF"}, key ${cfg.apiKey ? "set" : "NOT set"})`);

const tick = async (fn) => {
  try {
    await fn();
  } finally {
    lastBeat = Date.now();
  }
};

await tick(checkMarkets);
await tick(checkAccount);
await tick(housekeeping);
setInterval(() => tick(checkMarkets), cfg.marketsEverySec * 1000);
setInterval(() => tick(checkAccount), cfg.accountEverySec * 1000);
setInterval(() => tick(housekeeping), 60_000);
