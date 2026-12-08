// Data scout: for markets that resolve on a live official reading, OUR CODE fetches the official data, compares it
// with the threshold in the question and writes the evidence note itself. No model is involved, so nothing can be
// invented: every figure, time and URL in a note comes straight from an API response, and the YES/NO direction is
// computed from the numbers. The result feeds the same draft -> quick check -> Telegram -> submit gate as any draft.
import { safeFetchJson, safeFetchAllowedText } from "./safefetch.js";

export const DATA_HOSTS = new Set(["api.water.noaa.gov", "data.elexon.co.uk", "raw.githubusercontent.com"]);
export const MAX_LIVE_AGE_MS = 3 * 3600_000; // an observed or published reading older than this is stale
export const MAX_FORECAST_AGE_MS = 12 * 3600_000; // a forecast is usable if it was issued within this long ago
export const MAX_RIVER_FORECAST_AGE_MS = 24 * 3600_000; // river forecasts are issued once or twice a day and change slowly

export const fetchOfficialJson = (url, opts = {}) => safeFetchJson(url, { allowHosts: DATA_HOSTS, ...opts });
export const fetchOfficialText = (url, opts = {}) => safeFetchAllowedText(url, { allowHosts: DATA_HOSTS, ...opts });

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const num = (s) => Number(String(s).replace(/,/g, ""));
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const short = (ms) => iso(ms).replace("T", " ").replace(/:\d\dZ$/, " UTC");

/** The target moment ("12:00 UTC on Dec 8, 2026"), the threshold and which side of it means YES, all read from the question. */
export function parseQuestion(question) {
  const q = String(question ?? "");
  const t = q.match(/(\d{1,2}):(\d{2})\s*UTC\s+on\s+([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})/);
  const mon = t ? MONTHS[t[3].slice(0, 3).toLowerCase()] : undefined;
  // some questions give a settlement period instead of a clock time ("for Dec 9, 2026 settlement period 36"): GB periods are 30 minutes from 00:00, which is UTC in winter
  let target = t && mon !== undefined ? Date.UTC(Number(t[5]), mon, Number(t[4]), Number(t[1]), Number(t[2])) : null;
  if (target === null) {
    const sp = q.match(/for\s+([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})\s+settlement\s+period\s+(\d{1,2})\b/i);
    const smon = sp ? MONTHS[sp[1].slice(0, 3).toLowerCase()] : undefined;
    const period = sp ? Number(sp[4]) : 0;
    const winter = smon === 10 || smon === 11 || smon === 0 || smon === 1; // GB local time equals UTC only in winter
    if (sp && winter && period >= 1 && period <= 48) target = Date.UTC(Number(sp[3]), smon, Number(sp[2])) + (period - 1) * 30 * 60_000;
  }
  const th = q.match(/(\d[\d,]*(?:\.\d+)?)\s*(ft|MW)\b/i);
  let op = null;
  if (/≥|>=|at least|at or above|or higher|or above|\d\s*(?:MW|ft)\s*\+/i.test(q)) op = "ge";
  else if (/≤|<=|at most|or lower|or below/i.test(q)) op = "le";
  else if (/\b(below|under|less than)\b|</i.test(q)) op = "lt";
  else if (/\b(above|over|exceeds?|greater than)\b|>/i.test(q)) op = "gt";
  return { target, threshold: th ? num(th[1]) : null, unit: th ? th[2] : null, op };
}

const holds = (v, op, t) => (op === "ge" ? v >= t : op === "le" ? v <= t : op === "lt" ? v < t : v > t);
const opWords = { ge: "at or above", le: "at or below", lt: "below", gt: "above" };

/** Pure decision: which way the number points. Returns null when it is too close to call. */
export function decide({ value, threshold, op, margin }) {
  if (![value, threshold, margin].every(Number.isFinite) || !opWords[op]) return null;
  const gap = Math.round((value - threshold) * 1000) / 1000;
  if (Math.abs(gap) <= margin) return null;
  return { direction: holds(value, op, threshold) ? "yes" : "no", gap };
}

const gapText = (gap, unit, threshold) => `${Math.abs(gap).toFixed(unit === "ft" ? 1 : 0)} ${unit} ${gap < 0 ? "below" : "above"} the ${threshold} ${unit} threshold`;
const fmtThreshold = (v) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });

/* ---------------- NWS water gauge (NWPS stageflow) ---------------- */

/** NWPS /gauges/{id}/stageflow -> time-sorted [{t, v}] for observed and forecast, with the issue times. */
export function parseNwpsStageflow(json) {
  const series = (s) =>
    (Array.isArray(s?.data) ? s.data : [])
      .map((d) => ({ t: Date.parse(d.validTime), v: Number(d.primary) }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > -900) // -999 is "missing"
      .sort((a, b) => a.t - b.t);
  const issued = (s) => (s?.issuedTime ? Date.parse(s.issuedTime) : NaN);
  return { observed: series(json?.observed), forecast: series(json?.forecast), observedIssued: issued(json?.observed), forecastIssued: issued(json?.forecast), unit: json?.forecast?.primaryUnits ?? json?.observed?.primaryUnits ?? "ft" };
}

/** The forecast value at the target time: an exact point, or a straight line between the two points around it (flagged). */
export function forecastAt(points, target, maxGapMs = 6 * 3600_000) {
  const exact = points.find((p) => p.t === target);
  if (exact) return { v: exact.v, interpolated: false };
  const before = [...points].reverse().find((p) => p.t < target);
  const after = points.find((p) => p.t > target);
  if (!before || !after || after.t - before.t > maxGapMs) return null;
  const v = before.v + ((after.v - before.v) * (target - before.t)) / (after.t - before.t);
  return { v: Math.round(v * 100) / 100, interpolated: true, from: before, to: after };
}

const gaugeSource = {
  id: "nws-gauge",
  name: "NWS NWPS river gauge forecast",
  margin: 0.2, // ft
  match(market) {
    const text = `${market.question} ${(market.dataSources ?? []).join(" ")}`;
    const id = text.match(/\bgauge\s+([A-Z]{4}\d)\b/)?.[1] ?? text.match(/water\.noaa\.gov\/gauges\/([a-z]{4}\d)\b/i)?.[1]?.toUpperCase();
    const q = parseQuestion(market.question);
    if (!id || q.unit?.toLowerCase() !== "ft" || !q.op || !Number.isFinite(q.threshold) || !q.target) return null;
    return { id, ...q };
  },
  async fetch(p, { fetchJson, now }) {
    const url = `https://api.water.noaa.gov/nwps/v1/gauges/${p.id}/stageflow`;
    const g = parseNwpsStageflow(await fetchJson(url));
    if (p.target <= now) return { skip: "target_time_passed" };
    if (!Number.isFinite(g.forecastIssued) || now - g.forecastIssued > MAX_RIVER_FORECAST_AGE_MS) return { skip: "forecast_stale" };
    const f = forecastAt(g.forecast, p.target);
    if (!f) return { skip: "no_forecast_for_target_time" };
    const d = decide({ value: f.v, threshold: p.threshold, op: p.op, margin: this.margin });
    if (!d) return { skip: "too_close_to_call" };
    const lastObs = g.observed[g.observed.length - 1];
    const obs = lastObs && now - lastObs.t <= MAX_LIVE_AGE_MS ? ` The latest observed stage, which is what the listed page shows, is ${lastObs.v} ft at ${short(lastObs.t)}.` : "";
    const how = f.interpolated ? ` (straight-line value between the official forecast points ${f.from.v} ft at ${short(f.from.t)} and ${f.to.v} ft at ${short(f.to.t)}; there is no forecast point at exactly that time)` : "";
    const fact = `OFFICIAL FORECAST, not the observed reading: the NWS forecast for gauge ${p.id}, issued ${short(g.forecastIssued)}, is ${f.v} ft at ${short(p.target)}${how}, which is ${gapText(d.gap, "ft", fmtThreshold(p.threshold))}. Direction computed by code: ${d.direction.toUpperCase()}.${obs}`;
    return {
      sourceName: this.name,
      draft: {
        fact,
        date: iso(g.forecastIssued).slice(0, 10),
        source_url: url,
        publisher: "NOAA National Water Prediction Service (NWS)",
        quote: `NWS NWPS forecast, gauge ${p.id}: ${f.v} ft valid ${iso(p.target)}, issued ${iso(g.forecastIssued)}`,
        identity: `nws-gauge|${p.id}|${iso(p.target)}|${iso(g.forecastIssued)}|${f.v}`,
        why: `The resolution reads the official ${p.id} stage at ${short(p.target)} against ${fmtThreshold(p.threshold)} ft; the official forecast for that hour is ${gapText(d.gap, "ft", fmtThreshold(p.threshold))}. Numbers were fetched and compared by code.`,
        direction: d.direction,
      },
    };
  },
};

/* ---------------- Elexon national demand (INDO) day-ahead forecast ---------------- */

/** Elexon /datasets/NDF (national demand forecast, boundary N) -> the newest forecast row for one half hour. */
export function parseElexonNdf(json, startMs) {
  const rows = (Array.isArray(json?.data) ? json.data : [])
    .filter((r) => r.boundary === "N" && Date.parse(r.startTime) === startMs && Number.isFinite(Number(r.demand)))
    .map((r) => ({ settlementPeriod: r.settlementPeriod, publishTime: Date.parse(r.publishTime), nationalDemand: Number(r.demand) }))
    .sort((a, b) => b.publishTime - a.publishTime);
  return rows[0] ?? null;
}

/** Elexon /demand/outturn/stream -> newest published INDO row (the live reading). */
export function parseElexonIndo(json) {
  const rows = (Array.isArray(json) ? json : [])
    .map((r) => ({ publishTime: Date.parse(r.publishTime), startTime: Date.parse(r.startTime), settlementPeriod: r.settlementPeriod, demand: Number(r.initialDemandOutturn) }))
    .filter((r) => Number.isFinite(r.publishTime) && Number.isFinite(r.demand))
    .sort((a, b) => b.publishTime - a.publishTime);
  return rows[0] ?? null;
}

const elexonSource = {
  id: "elexon-indo",
  name: "Elexon / NESO day-ahead national demand forecast",
  margin: 500, // MW, about 1.2% of the threshold: a day-ahead forecast is not exact
  match(market) {
    const q = parseQuestion(market.question);
    if (!/elexon/i.test(`${market.question} ${(market.dataSources ?? []).join(" ")}`) || !/\bINDO\b/.test(market.question)) return null;
    if (q.unit?.toLowerCase() !== "mw" || !q.op || !Number.isFinite(q.threshold) || !q.target || q.target % (30 * 60_000) !== 0) return null;
    return q;
  },
  async fetch(p, { fetchJson, now }) {
    // the forecast for a half hour tomorrow was published earlier today: ask for everything published in the last 12 hours
    const from = iso(Math.floor((now - MAX_FORECAST_AGE_MS) / 60_000) * 60_000);
    const to = iso(Math.floor(now / 60_000) * 60_000);
    const url = `https://data.elexon.co.uk/bmrs/api/v1/datasets/NDF?publishDateTimeFrom=${from}&publishDateTimeTo=${to}&format=json`;
    if (p.target <= now) return { skip: "target_time_passed" };
    const row = parseElexonNdf(await fetchJson(url), p.target);
    if (!row) return { skip: "no_forecast_for_target_time" };
    if (now - row.publishTime > MAX_FORECAST_AGE_MS) return { skip: "forecast_stale" };
    const d = decide({ value: row.nationalDemand, threshold: p.threshold, op: p.op, margin: this.margin });
    if (!d) return { skip: "too_close_to_call" };
    let outturn = "";
    try {
      const day = iso(now).slice(0, 10);
      const live = parseElexonIndo(await fetchJson(`https://data.elexon.co.uk/bmrs/api/v1/demand/outturn/stream?settlementDateFrom=${day}&settlementDateTo=${day}&format=json`));
      if (live && now - live.publishTime <= MAX_LIVE_AGE_MS) outturn = ` For reference, the latest INDO outturn is ${live.demand} MW for the half hour starting ${short(live.startTime)}, published ${short(live.publishTime)}.`;
    } catch {
      /* the context line is optional: the forecast stands on its own */
    }
    const fact = `OFFICIAL FORECAST, not an outturn: the day-ahead national demand forecast (NDF) for the GB half hour starting ${short(p.target)} (settlement period ${row.settlementPeriod}), published ${short(row.publishTime)}, is ${row.nationalDemand} MW, which is ${gapText(d.gap, "MW", fmtThreshold(p.threshold))}. Direction computed by code: ${d.direction.toUpperCase()}. INDO is the initial outturn of this national demand quantity; the forecast can differ from it.${outturn}`;
    return {
      sourceName: this.name,
      draft: {
        fact,
        date: iso(row.publishTime).slice(0, 10),
        source_url: url,
        publisher: "Elexon Insights Solution (NESO day-ahead demand forecast)",
        quote: `Elexon Insights INDO market, GB period ${row.settlementPeriod}: NDF boundary N demand ${row.nationalDemand} MW, startTime ${iso(p.target)}, publishTime ${iso(row.publishTime)}`,
        identity: `elexon-ndf|${iso(p.target)}|${iso(row.publishTime)}|${row.nationalDemand}`,
        why: `The resolution compares the INDO value for GB period ${row.settlementPeriod} with ${fmtThreshold(p.threshold)} MW; the published forecast of that quantity is ${gapText(d.gap, "MW", fmtThreshold(p.threshold))}. Numbers were fetched and compared by code.`,
        direction: d.direction,
      },
    };
  },
};

/* ---------------- Kubernetes release schedule (kubernetes/sig-release) ---------------- */

const ORD = /(\d{1,2})(?:st|nd|rd|th)?/;

/** The schedule table row for a release, whitespace collapsed ("v1.38.0-rc.1 released | Branch Manager | Wednesday 9th December 2026 | week 15"), and its planned day (UTC midnight). */
export function findK8sScheduleRow(markdown, tag) {
  const esc = tag.replace(/[.\-+]/g, "\\$&");
  const row = String(markdown ?? "").split("\n").find((l) => new RegExp(`\\|\\s*\\**\\s*${esc}\\s+released`, "i").test(l));
  if (!row) return null;
  const d = row.match(new RegExp(`(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\s+${ORD.source}\\s+([A-Za-z]{3,9})\\s+(\\d{4})`));
  const mon = d ? MONTHS[d[2].slice(0, 3).toLowerCase()] : undefined;
  if (!d || mon === undefined) return null;
  const text = row.split("|").map((c) => c.replace(/\*\*/g, "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 4).join(" | ");
  const title = String(markdown).match(/^title:\s*"([^"\n]+)"/m)?.[1]?.trim();
  return { planned: Date.UTC(Number(d[3]), mon, Number(d[1])), text, title, dayText: d[0].replace(/\s+/g, " ") };
}

/** The planned day of a release from the schedule table, or null. */
export function parseK8sScheduleRow(markdown, tag) {
  return findK8sScheduleRow(markdown, tag)?.planned ?? null;
}

const k8sSource = {
  id: "k8s-release-schedule",
  name: "Kubernetes SIG Release schedule",
  minLeadMs: 6 * 3600_000, // the planned day must end at least this long before the deadline to call YES
  match(market) {
    const q = String(market.question ?? "");
    const v = q.match(/Kubernetes\s+(v(\d+)\.(\d+)\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)\s+be\s+published\s+as\s+a\s+GitHub\s+release\s+by\s+([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*UTC/i);
    if (!v) return null;
    const mon = MONTHS[v[4].slice(0, 3).toLowerCase()];
    if (mon === undefined) return null;
    return { tag: v[1], minor: `${v[2]}.${v[3]}`, deadline: Date.UTC(Number(v[6]), mon, Number(v[5]), Number(v[7]), Number(v[8])) };
  },
  async fetch(p, { fetchText, now }) {
    if (!fetchText) return { skip: "no_text_fetcher" };
    if (p.deadline <= now) return { skip: "target_time_passed" };
    const url = `https://raw.githubusercontent.com/kubernetes/sig-release/master/releases/release-${p.minor}/README.md`;
    const found = findK8sScheduleRow(await fetchText(url), p.tag);
    if (!found) return { skip: "no_schedule_row" };
    const planned = found.planned;
    const plannedEnd = planned + 24 * 3600_000 - 1; // the whole planned day (UTC) is allowed
    let direction;
    if (plannedEnd + this.minLeadMs <= p.deadline) direction = "yes";
    else if (planned > p.deadline) direction = "no";
    else return { skip: "too_close_to_call" };
    const day = iso(planned).slice(0, 10);
    const hours = Math.round(((p.deadline - plannedEnd) / 3600_000) * 10) / 10;
    const rel = direction === "yes" ? `the end of that planned day is ${hours} h before the deadline of ${short(p.deadline)}` : `that day is after the deadline of ${short(p.deadline)}`;
    const fact = `SCHEDULE, not a confirmation: the Kubernetes SIG Release schedule for ${p.minor} plans ${p.tag} for ${found.dayText} (${day}, UTC day); ${rel}. The row on that page reads: \"${found.text}\". A planned date can slip, and this does not show that the release exists yet. Direction computed by code: ${direction.toUpperCase()}.`;
    const today = iso(now).slice(0, 10);
    return {
      sourceName: this.name,
      draft: {
        fact,
        date: today,
        source_url: url,
        publisher: "Kubernetes SIG Release (kubernetes/sig-release)",
        quote: found.title ? `${found.title} ... ${found.text}` : found.text,
        identity: `k8s-schedule|${p.tag}|${day}|${direction}`,
        why: `The question asks whether ${p.tag} is published by ${short(p.deadline)}. The project's own release schedule plans it for ${day}, and ${rel}. Numbers and dates were fetched and compared by code.`,
        direction,
      },
    };
  },
};

export const DATA_SOURCES = [gaugeSource, elexonSource, k8sSource];

/** The first registered data source whose matcher accepts this market, with its parsed parameters. */
export function matchDataSource(market, sources = DATA_SOURCES) {
  for (const s of sources) {
    const params = s.match(market);
    if (params) return { source: s, params };
  }
  return null;
}

/** Fetch, decide, compose. Returns {draft, sourceName} or {skip: reason}. A fetch error is a skip, never a guess. */
export async function runDataSource(matched, { fetchJson = fetchOfficialJson, fetchText = fetchOfficialText, now = Date.now() } = {}) {
  try {
    return await matched.source.fetch(matched.params, { fetchJson, fetchText, now });
  } catch (e) {
    return { skip: `fetch_failed:${e.message}` };
  }
}
