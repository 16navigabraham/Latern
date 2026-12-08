import http from "node:http";
import { loadConfig } from "./config.js";
import { createDelphi } from "./delphi.js";
import { createNotifier } from "./telegram.js";
import { loadState, saveState } from "./state.js";
import { fmt } from "./format.js";
import { planMarketAlerts, planResultAlerts, planHealth, planDeadline, digestDue } from "./diff.js";
import { createMeta } from "./meta.js";
import { createWriter } from "./submit.js";
import { createTelegram } from "./tg.js";
import { createAgent, runBot, summarizeScout } from "./agent.js";
import { safeFetchText } from "./safefetch.js";
import { fetchOfficialJson } from "./datascout.js";

const cfg = loadConfig();
const delphi = createDelphi(cfg);
const notify = createNotifier({ token: cfg.telegramToken, adminId: cfg.adminId });
const store = { state: loadState(cfg.stateFile), save() { saveState(cfg.stateFile, this.state); } };
let lastBeat = Date.now();
let openCount = 0;
let lastLimits = null;
let totalSubmissions = null;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const persist = () => store.save();
async function send(alerts) {
  for (const a of alerts) await notify(fmt(a));
}

let scoutNow = null; // set below once the agent exists

async function checkMarkets() {
  try {
    const raw = await delphi.markets();
    const plan = planMarketAlerts(store.state, raw, Date.now());
    store.state = plan.state;
    openCount = plan.openCount;
    persist();
    await send(plan.alerts);
    log(`markets: ${raw.length} listed, ${openCount} open, ${plan.alerts.length} alert(s)`);
    // a market was just listed: the first strong evidence earns the most, so look at it now instead of waiting for the timer
    if (scoutNow && plan.alerts.some((a) => a.type === "new_market")) setTimeout(() => scoutNow("new market"), 15_000);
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
    const plan = planResultAlerts(store.state, subs);
    store.state = plan.state;
    await send(plan.alerts);
    log(`account: ${subs.length} submission(s), ${plan.alerts.length} result alert(s)`);
  } catch (e) {
    ok = false;
    reason = e.message;
    log(`account check failed: ${e.message}`);
  }
  const h = planHealth(store.state, ok, reason);
  store.state = h.state;
  persist();
  await send(h.alerts);
}

async function housekeeping() {
  const now = Date.now();
  const d = planDeadline(store.state, now);
  store.state = d.state;
  const day = digestDue(store.state, now);
  const alerts = [...d.alerts];
  if (day) {
    store.state = { ...store.state, digestDay: day };
    alerts.push({ type: "digest", open: openCount, left: lastLimits?.submitsLeftThisHour, total: totalSubmissions });
  }
  persist();
  await send(alerts);
}

// The scout: only runs when Telegram AND the Meta key AND the Delphi key are set. It never submits without your tap.
const telegramOn = Boolean(cfg.telegramToken && cfg.adminId);
const tg = telegramOn ? createTelegram({ token: cfg.telegramToken, adminId: cfg.adminId }, fetch, log) : null;
const meta = cfg.metaKey ? createMeta({ apiKey: cfg.metaKey, model: cfg.metaModel }) : null;
const agent =
  tg && cfg.apiKey
    ? createAgent({
        cfg,
        store,
        delphi,
        meta,
        writer: createWriter({ ...cfg, agentModel: cfg.metaModel }),
        tg,
        fetchText: (u) => safeFetchText(u),
        fetchJson: (u) => fetchOfficialJson(u),
        log,
      })
    : null;

// A tiny health endpoint for Docker. It reports only that the loop is alive.
http
  .createServer((req, res) => {
    const alive = Date.now() - lastBeat < 20 * 60_000;
    res.writeHead(alive && req.url === "/health" ? 200 : 503, { "Content-Type": "text/plain" });
    res.end(alive ? "ok" : "stale");
  })
  .listen(cfg.healthPort, "127.0.0.1");

log(`Lantern watcher ${cfg.version} starting (telegram ${telegramOn ? "on" : "OFF"}, delphi key ${cfg.apiKey ? "set" : "NOT set"}, scout ${agent ? "ON, data scout + " + (meta ? cfg.metaModel : "no Meta key") : "off"})`);

const tick = async (fn) => {
  try {
    await fn();
  } catch (e) {
    log(`task error: ${e.message}`);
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

if (agent) {
  // so the "/" menu shows the commands in Telegram (not awaited; a failure is only logged)
  tg.setCommands([
    { command: "status", description: "What is going on, and progress toward 10 submissions" },
    { command: "scout", description: "Research a market now" },
    { command: "drafts", description: "Show drafts waiting for you, with buttons" },
    { command: "market", description: "Show raw data for one open market" },
    { command: "pause", description: "Pause scouting" },
    { command: "resume", description: "Resume scouting" },
    { command: "terms", description: "Show the competition terms" },
    { command: "accept", description: "Accept the terms: /accept <version>" },
    { command: "help", description: "List the commands" },
  ]);
  // commands and Approve/Skip buttons (never awaited: it runs for the life of the process)
  runBot({ tg, store, handle: (u) => agent.handleUpdate(u), log }).catch((e) => log(`bot stopped: ${e.message}`));
  // runs with or without a Meta key: the data scout needs none, and the model part is capped (0 by default)
  scoutNow = (why) =>
    tick(async () => {
      const report = await agent.scoutOnce();
      log(`scout (${why}): ${report.replace(/\n/g, " | ")}`);
      const line = summarizeScout(report);
      if (line) await tg.send(line);
    });
  // first run 2 minutes after start, so a deploy does not delay it; then every 15 minutes (free for the data scout)
  setTimeout(() => scoutNow("timer"), 2 * 60_000);
  setInterval(() => scoutNow("timer"), cfg.scoutEveryMin * 60_000);
}
