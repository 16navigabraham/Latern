import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseQuestion, decide, parseNwpsStageflow, forecastAt, parseElexonNdf, parseElexonIndo, matchDataSource, runDataSource, DATA_SOURCES } from "../src/datascout.js";
import { safeFetchJson } from "../src/safefetch.js";
import { rateDraft, composeNote } from "../src/scout.js";
import { createAgent } from "../src/agent.js";

const fx = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const GAUGE_Q = "Will NWS gauge CIRI2 (Ohio R. at Cairo, IL) read ≥17.5 ft at 12:00 UTC on Dec 8, 2026?";
const ELEXON_Q = "Will Elexon Insights show an INDO below 42,500 MW for GB in the half hour starting 17:30 UTC on Dec 8, 2026 (period 36)?";
const REE_Q = "Will Spain's real-time electricity demand at 20:30 CET on Dec 8, 2026 be 33,000 MW or higher per REE REData?";
const gaugeMarket = { address: "0xg", question: GAUGE_Q, dataSources: ["https://water.noaa.gov/gauges/ciri2"] };
const elexonMarket = { address: "0xe", question: ELEXON_Q, dataSources: ["https://bmrs.elexon.co.uk/demand-outturn", "https://bmrs.elexon.co.uk/api-documentation"] };
const NOW = Date.parse("2026-12-07T09:20:00Z");

test("parseQuestion reads target time, threshold, unit and side of the threshold", () => {
  assert.deepEqual(parseQuestion(GAUGE_Q), { target: Date.parse("2026-12-08T12:00:00Z"), threshold: 17.5, unit: "ft", op: "ge" });
  assert.deepEqual(parseQuestion(ELEXON_Q), { target: Date.parse("2026-12-08T17:30:00Z"), threshold: 42500, unit: "MW", op: "lt" });
  assert.equal(parseQuestion(REE_Q).op, "ge");
  assert.equal(parseQuestion(REE_Q).threshold, 33000);
  assert.equal(parseQuestion("Will it be above 3 ft?").op, "gt");
});

test("decide: direction comes from the numbers; near-threshold and bad input give nothing", () => {
  assert.deepEqual(decide({ value: 25.4, threshold: 17.5, op: "ge", margin: 0.2 }), { direction: "yes", gap: 7.9 });
  assert.deepEqual(decide({ value: 17.1, threshold: 17.5, op: "ge", margin: 0.2 }), { direction: "no", gap: -0.4 });
  assert.deepEqual(decide({ value: 40518, threshold: 42500, op: "lt", margin: 500 }), { direction: "yes", gap: -1982 });
  assert.equal(decide({ value: 43000, threshold: 42500, op: "lt", margin: 500 }), null); // inside the margin
  assert.equal(decide({ value: 17.6, threshold: 17.5, op: "ge", margin: 0.2 }), null);
  assert.equal(decide({ value: 17.5, threshold: 17.5, op: "ge", margin: 0 }), null); // exactly on the line is never called
  assert.equal(decide({ value: NaN, threshold: 1, op: "ge", margin: 0 }), null);
  assert.equal(decide({ value: 1, threshold: 1, op: null, margin: 0 }), null);
});

test("NWPS stageflow parser (real CIRI2 response)", () => {
  const g = parseNwpsStageflow(fx("nwps-ciri2-stageflow.json"));
  assert.equal(g.unit, "ft");
  assert.equal(g.forecastIssued, Date.parse("2026-12-06T16:54:00Z"));
  assert.equal(g.observed.at(-1).v, 23.63);
  assert.equal(forecastAt(g.forecast, Date.parse("2026-12-08T12:00:00Z")).v, 25.4);
  const mid = forecastAt(g.forecast, Date.parse("2026-12-08T09:00:00Z")); // between 24.5 (06Z) and 25.4 (12Z)
  assert.equal(mid.interpolated, true);
  assert.equal(mid.v, 24.95);
  assert.equal(forecastAt(g.forecast, Date.parse("2026-12-30T00:00:00Z")), null);
  assert.deepEqual(parseNwpsStageflow({}).forecast, []);
  assert.deepEqual(parseNwpsStageflow({ forecast: { data: [{ validTime: "2026-12-08T00:00:00Z", primary: -999 }] } }).forecast, []); // -999 = missing
});

test("Elexon parsers (real NDF and INDO responses)", () => {
  const row = parseElexonNdf(fx("elexon-ndf-dataset.json"), Date.parse("2026-12-08T17:30:00Z"));
  assert.equal(row.settlementPeriod, 36);
  assert.equal(row.nationalDemand, 40518);
  assert.equal(row.publishTime, Date.parse("2026-12-07T08:45:00Z"));
  assert.equal(parseElexonNdf(fx("elexon-ndf-dataset.json"), Date.parse("2026-12-08T03:00:00Z")), null);
  const indo = parseElexonIndo(fx("elexon-indo-stream.json"));
  assert.equal(indo.demand, 36504);
  assert.equal(parseElexonIndo([]), null);
});

test("registry matches the CIRI2, Elexon INDO and Kubernetes release markets and nothing else (REE is not registered)", () => {
  assert.equal(matchDataSource(gaugeMarket).source.id, "nws-gauge");
  assert.equal(matchDataSource(gaugeMarket).params.id, "CIRI2");
  assert.equal(matchDataSource(elexonMarket).source.id, "elexon-indo");
  assert.equal(matchDataSource({ address: "0xr", question: REE_Q, dataSources: [] }), null);
  assert.equal(matchDataSource({ address: "0xx", question: "Will the council approve the plan?", dataSources: [] }), null);
  assert.equal(DATA_SOURCES.length, 3);
});

const jsonFor = (table) => async (url) => {
  const hit = Object.entries(table).find(([k]) => url.includes(k));
  if (!hit) throw new Error("http_404");
  return hit[1];
};

test("gauge: a fresh forecast gives a YES note with exact figures, times, URL and gap", async () => {
  const fetchJson = jsonFor({ "/gauges/CIRI2/stageflow": fx("nwps-ciri2-stageflow.json") });
  const r = await runDataSource(matchDataSource(gaugeMarket), { fetchJson, now: Date.parse("2026-12-07T04:00:00Z") });
  assert.equal(r.draft.direction, "yes");
  assert.match(r.draft.fact, /OFFICIAL FORECAST, not the observed reading/);
  assert.match(r.draft.fact, /25\.4 ft at 2026-12-08 12:00 UTC/);
  assert.match(r.draft.fact, /7\.9 ft above the 17\.5 ft threshold/);
  assert.match(r.draft.fact, /issued 2026-12-06 16:54 UTC/);
  assert.equal(r.draft.source_url, "https://api.water.noaa.gov/nwps/v1/gauges/CIRI2/stageflow");
  assert.equal(r.draft.date, "2026-12-06");
});

test("gauge: a forecast issued more than 24 h ago, or a target in the past, gives no draft", async () => {
  const fetchJson = jsonFor({ "/gauges/CIRI2/stageflow": fx("nwps-ciri2-stageflow.json") });
  assert.ok((await runDataSource(matchDataSource(gaugeMarket), { fetchJson, now: NOW })).draft); // 16.5 h old: usable for a river
  assert.deepEqual(await runDataSource(matchDataSource(gaugeMarket), { fetchJson, now: Date.parse("2026-12-07T17:00:00Z") }), { skip: "forecast_stale" }); // 24 h 6 min old
  assert.deepEqual(await runDataSource(matchDataSource(gaugeMarket), { fetchJson, now: Date.parse("2026-12-08T13:00:00Z") }), { skip: "target_time_passed" });
});

test("gauge: a forecast within the margin of the threshold gives no draft; a lower forecast gives NO", async () => {
  const doc = fx("nwps-ciri2-stageflow.json");
  const set = (v) => ({ ...doc, forecast: { ...doc.forecast, data: doc.forecast.data.map((d) => (d.validTime === "2026-12-08T12:00:00Z" ? { ...d, primary: v } : d)) } });
  const now = Date.parse("2026-12-07T04:00:00Z");
  assert.deepEqual(await runDataSource(matchDataSource(gaugeMarket), { fetchJson: jsonFor({ stageflow: set(17.6) }), now }), { skip: "too_close_to_call" });
  const r = await runDataSource(matchDataSource(gaugeMarket), { fetchJson: jsonFor({ stageflow: set(17.1) }), now });
  assert.equal(r.draft.direction, "no");
  assert.match(r.draft.fact, /0\.4 ft below the 17\.5 ft threshold/);
});

test("gauge: a fetch failure is a skip, never a guess", async () => {
  const r = await runDataSource(matchDataSource(gaugeMarket), { fetchJson: async () => { throw new Error("http_503"); }, now: NOW });
  assert.deepEqual(r, { skip: "fetch_failed:http_503" });
});

test("Elexon: forecast 40,518 MW vs 'below 42,500 MW' is YES by 1,982 MW, with period, publish time and URL", async () => {
  const fetchJson = jsonFor({ "datasets/NDF": fx("elexon-ndf-dataset.json"), "demand/outturn/stream": fx("elexon-indo-stream.json") });
  const r = await runDataSource(matchDataSource(elexonMarket), { fetchJson, now: NOW });
  assert.equal(r.draft.direction, "yes");
  assert.match(r.draft.fact, /settlement period 36/);
  assert.match(r.draft.fact, /40518 MW/);
  assert.match(r.draft.fact, /1982 MW below the 42,500 MW threshold/);
  assert.match(r.draft.fact, /published 2026-12-07 08:45 UTC/);
  assert.match(r.draft.fact, /latest INDO outturn is 36504 MW/);
  assert.match(r.draft.source_url, /^https:\/\/data\.elexon\.co\.uk\/bmrs\/api\/v1\/datasets\/NDF\?publishDateTimeFrom=2026-12-06T21:20:00Z&publishDateTimeTo=2026-12-07T09:20:00Z/);
});

test("Elexon: stale forecast, near-threshold and a failing outturn lookup", async () => {
  const ndf = fx("elexon-ndf-dataset.json");
  const withValue = (v) => ({ ...ndf, data: ndf.data.map((d) => ({ ...d, demand: v })) });
  const m = matchDataSource(elexonMarket);
  assert.deepEqual(await runDataSource(m, { fetchJson: jsonFor({ "datasets/NDF": ndf }), now: Date.parse("2026-12-07T21:00:00Z") }), { skip: "forecast_stale" }); // 12h15 old
  assert.deepEqual(await runDataSource(m, { fetchJson: jsonFor({ "datasets/NDF": withValue(42300) }), now: NOW }), { skip: "too_close_to_call" });
  const high = await runDataSource(m, { fetchJson: jsonFor({ "datasets/NDF": withValue(44000) }), now: NOW }); // outturn lookup 404s: note still made
  assert.equal(high.draft.direction, "no");
  assert.doesNotMatch(high.draft.fact, /latest INDO outturn/);
  assert.deepEqual(await runDataSource(m, { fetchJson: jsonFor({ "datasets/NDF": { data: [] } }), now: NOW }), { skip: "no_forecast_for_target_time" });
});

test("a data-scout draft passes the existing quick check, and official hosts are recognised", async () => {
  const fetchJson = jsonFor({ "datasets/NDF": fx("elexon-ndf-dataset.json"), "demand/outturn/stream": fx("elexon-indo-stream.json") });
  const { draft } = await runDataSource(matchDataSource(elexonMarket), { fetchJson, now: NOW });
  const r = rateDraft({ note: composeNote(draft), fact: draft.fact, link: draft.source_url, question: ELEXON_Q, weak: false, quote: draft.quote }, "2026-12-07");
  assert.equal(r.good, r.total, JSON.stringify(r.checks));
  for (const link of ["https://api.water.noaa.gov/x", "https://api.weather.gov/x", "https://data.elexon.co.uk/x", "https://apidatos.ree.es/x", "https://api.esios.ree.es/x", "https://www.ons.gov.uk/x", "https://www.stats.gov.cn/x"]) {
    assert.ok(rateDraft({ note: "As of 2026-12-07: 5", fact: "5", link, question: "q", quote: "" }, "2026-12-07").checks.some((c) => c.ok && /Official-looking/.test(c.text)), link);
  }
});

test("safeFetchJson: https only, allow-listed host only, no redirects, JSON only, size cap", async () => {
  const allowHosts = new Set(["data.elexon.co.uk"]);
  const lookup = async () => [{ address: "93.184.216.34" }];
  const ok = (body, type = "application/json", status = 200, headers = {}) => async () => new Response(body, { status, headers: { "content-type": type, ...headers } });
  assert.deepEqual(await safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok('{"a":1}') }), { a: 1 });
  await assert.rejects(safeFetchJson("http://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok("{}") }), /bad_scheme/);
  await assert.rejects(safeFetchJson("https://evil.example.com/a", { allowHosts, lookup, fetchFn: ok("{}") }), /host_not_allowed/);
  await assert.rejects(safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok("", "text/plain", 302, { location: "https://evil.example.com/" }) }), /http_302|not_json/);
  await assert.rejects(safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok("<html>", "text/html") }), /not_json/);
  await assert.rejects(safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok("not json") }), /bad_json/);
  await assert.rejects(safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup, fetchFn: ok("x".repeat(3_000_001)) }), /too_large/);
  await assert.rejects(safeFetchJson("https://data.elexon.co.uk/a", { allowHosts, lookup: async () => [{ address: "10.0.0.1" }], fetchFn: ok("{}") }), /private_address/);
});

/* ---- wiring into the agent ---- */
function agentWith({ markets, fetchJson, metaCalls, state = {}, now = NOW, dataScout = true }) {
  const sent = [];
  const store = { state, save() {} };
  const agent = createAgent({
    cfg: { scoutFromUtc: 5, scoutToUtc: 21, maxPending: 3, metaMaxPerDay: 24, scoutSkipCategories: ["sport"] },
    store,
    delphi: { markets: async () => markets, limits: async () => ({}) },
    meta: { research: async () => { metaCalls.n++; throw new Error("meta must not be used"); } },
    writer: {},
    tg: { send: async (text, buttons) => { sent.push({ text, buttons }); return { message_id: sent.length }; }, edit: async () => {}, answer: async () => {}, isAdmin: () => true },
    fetchText: async () => { throw new Error("no"); },
    fetchJson,
    dataScout,
    now: () => now,
    log: () => {},
  });
  return { agent, sent, store };
}
const raw = (address, question, yes, dataSources) => ({ address, question, status: "open", odds: { yes, no: 1 - yes }, evidenceCutoffAt: "2026-12-07T12:00:00Z", dataSources, listedAt: "2026-12-04T00:00:00Z", potsRemaining: { judgement: "9000000", settlement: "1" }, resolutionCriteria: "x" });

test("scoutOnce: a matching data source makes a draft with no Meta call and no daily-cap use; the draft names the source", async () => {
  const metaCalls = { n: 0 };
  const fetchJson = jsonFor({ "datasets/NDF": fx("elexon-ndf-dataset.json"), "demand/outturn/stream": fx("elexon-indo-stream.json") });
  const { agent, sent, store } = agentWith({ markets: [raw("0xe", ELEXON_Q, 0.61, elexonMarket.dataSources), raw("0xr", REE_Q, 0.32, [])], fetchJson, metaCalls });
  const report = await agent.scoutOnce();
  assert.match(report, /data scout: draft sent to you/);
  assert.equal(metaCalls.n, 1); // only the unmatched REE market falls back to Meta (its stub throws, so it is reported as failed)
  assert.match(report, /research failed/);
  assert.deepEqual(store.state.metaCalls, { "2026-12-07": 1 });
  const d = sent.find((s) => s.buttons);
  assert.match(d.text, /Found by: data scout \(Elexon \/ NESO day-ahead national demand forecast\)/);
  assert.match(d.text, /1982 MW below the 42,500 MW threshold/);
  assert.equal(d.buttons[0].length, 2); // Approve and Skip, unchanged
  assert.equal(Object.values(store.state.drafts)[0].direction, "yes");
});

test("scoutOnce: data-scout markets are tried even at 85% odds and with the Meta daily cap spent; a second run does not repeat", async () => {
  const metaCalls = { n: 0 };
  const doc = fx("nwps-ciri2-stageflow.json");
  const fresh = { ...doc, forecast: { ...doc.forecast, issuedTime: "2026-12-07T03:00:00Z" } };
  const { agent, sent, store } = agentWith({ markets: [raw("0xg", GAUGE_Q, 0.855, gaugeMarket.dataSources)], fetchJson: jsonFor({ stageflow: fresh }), metaCalls, state: { metaCalls: { "2026-12-07": 24 } } });
  assert.match(await agent.scoutOnce(), /data scout: draft sent to you/);
  assert.equal(metaCalls.n, 0);
  assert.equal(sent.filter((s) => s.buttons).length, 1);
  assert.match(await agent.scoutOnce(), /No market qualifies|already waiting|cap/); // cooldown / pending draft: nothing repeated
  assert.equal(Object.keys(store.state.drafts).length, 1);
});

test("scoutOnce: stale data gives no draft and no Meta fallback; both-sides and repeats are refused", async () => {
  const metaCalls = { n: 0 };
  const old = fx("nwps-ciri2-stageflow.json");
  const stale = jsonFor({ stageflow: { ...old, forecast: { ...old.forecast, issuedTime: "2026-12-06T08:00:00Z" } } }); // 25 h old
  const a = agentWith({ markets: [raw("0xg", GAUGE_Q, 0.855, [])], fetchJson: stale, metaCalls });
  assert.match(await a.agent.scoutOnce(), /no draft \(forecast_stale\)/);
  assert.equal(metaCalls.n, 0);
  assert.equal(a.sent.length, 0);
  const fetchJson = jsonFor({ "datasets/NDF": fx("elexon-ndf-dataset.json") });
  const b = agentWith({ markets: [raw("0xe", ELEXON_Q, 0.61, [])], fetchJson, metaCalls, state: { directions: { "0xe": "no" } } });
  assert.match(await b.agent.scoutOnce(), /would_submit_both_sides/);
  const c = agentWith({ markets: [raw("0xe", ELEXON_Q, 0.61, [])], fetchJson, metaCalls });
  await c.agent.scoutOnce();
  c.store.state.scouted = {}; // pretend the cooldown passed and the draft was handled
  for (const d of Object.values(c.store.state.drafts)) d.status = "skipped";
  assert.match(await c.agent.scoutOnce(), /already_drafted/);
});

test("scoutOnce: no data note on a market that already has a submission", async () => {
  const fetchJson = jsonFor({ "datasets/NDF": fx("elexon-ndf-dataset.json") });
  const a = agentWith({ markets: [raw("0xe", ELEXON_Q, 0.61, [])], fetchJson, metaCalls: { n: 0 }, state: { counts: { "0xe": 1 } } });
  assert.match(await a.agent.scoutOnce(), /already submitted on this market/);
  assert.equal(a.sent.length, 0);
});

test("parseQuestion: a settlement period and a 'MW+' threshold (the Dec 9 Elexon wording) are understood", () => {
  const q = parseQuestion("Will Elexon Insights publish a GB INDO of 39,700 MW+ for Dec 9, 2026 settlement period 36 by Dec 10 01:15 UTC?");
  assert.equal(q.target, Date.UTC(2026, 11, 9, 17, 30));
  assert.equal(q.threshold, 39700);
  assert.equal(q.op, "ge");
  assert.equal(q.unit, "MW");
  const m = matchDataSource({ address: "0xa", question: "Will Elexon Insights publish a GB INDO of 39,700 MW+ for Dec 9, 2026 settlement period 36 by Dec 10 01:15 UTC?", dataSources: ["https://bmrs.elexon.co.uk/demand-outturn"] });
  assert.equal(m.source.id, "elexon-indo");
  assert.equal(parseQuestion("Will Elexon publish INDO of 39,700 MW+ for Jul 9, 2026 settlement period 36?").target, null); // summer: periods are not UTC, so no guess
});
