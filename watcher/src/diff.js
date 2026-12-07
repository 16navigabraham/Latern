// Pure decision logic: given what we saw before and what we see now, which alerts to send.
// No network, no clock reads (time is passed in), so it can be tested exactly.
import { END_AT, usdc } from "./format.js";

export const CUTOFF_WARN_MS = 3 * 3600_000;
export const TERMINAL = new Set(["judged", "rejected", "failed", "unmatched"]);

export function normalizeMarket(m, now = Date.now()) {
  const cutoffAt = m.evidenceCutoffAt ?? null;
  let open;
  if (typeof m.evidenceOpen === "boolean") open = m.evidenceOpen;
  else open = (m.status ? m.status === "open" : true) && (cutoffAt ? Date.parse(cutoffAt) > now : true);
  const left = m.potsRemaining && typeof m.potsRemaining === "object" ? m.potsRemaining : null;
  const j = left && Number.isFinite(Number(left.judgement)) ? Number(left.judgement) : null;
  const pots = left ? `judgement ${usdc(left.judgement)} USDC, settlement ${usdc(left.settlement)} USDC` : m.potsRemaining === undefined || m.potsRemaining === null ? "unknown" : String(m.potsRemaining).slice(0, 80);
  return {
    category: String(m.category ?? "").toLowerCase(),
    categoryLabel: String(m.categoryLabel ?? ""),
    criteria: typeof m.resolutionCriteria === "string" ? m.resolutionCriteria : "",
    closesAt: m.closesAt ?? null,
    potJudgement: j,
    address: String(m.address ?? m.id ?? "").toLowerCase(),
    question: m.question ?? "",
    yes: typeof m.odds?.yes === "number" ? m.odds.yes : null,
    cutoffAt,
    open,
    pots,
  };
}

/** First run: record everything and say hello once. Later runs: alert on markets not seen before and on cutoffs within 3 hours. */
export function planMarketAlerts(state, rawMarkets, now) {
  const markets = rawMarkets.map((m) => normalizeMarket(m, now)).filter((m) => m.address);
  const open = markets.filter((m) => m.open);
  const seen = new Set(state.seen ?? []);
  const warned = new Set(state.warned ?? []);
  const alerts = [];

  if (state.seen === undefined) {
    alerts.push({ type: "first_run", open: open.length });
  } else {
    for (const m of open) if (!seen.has(m.address)) alerts.push({ type: "new_market", market: m });
  }
  for (const m of open) {
    if (m.cutoffAt && !warned.has(m.address)) {
      const left = Date.parse(m.cutoffAt) - now;
      if (left > 0 && left <= CUTOFF_WARN_MS) {
        alerts.push({ type: "cutoff_soon", market: m });
        warned.add(m.address);
      }
    }
  }
  markets.forEach((m) => seen.add(m.address));
  return { alerts, state: { ...state, seen: [...seen].slice(-500), warned: [...warned].slice(-500) }, openCount: open.length };
}

/** Alert once when a submission reaches a final status. The first run only records, so old results do not flood you. */
export function planResultAlerts(state, submissions) {
  const prev = state.statuses;
  const next = {};
  const alerts = [];
  for (const s of submissions) {
    next[s.id] = s.status;
    if (prev !== undefined && TERMINAL.has(s.status) && prev[s.id] !== s.status) alerts.push({ type: "result", submission: s });
  }
  // keep earlier entries too, so a submission that falls off the first page is not re-announced
  const merged = { ...(prev ?? {}), ...next };
  const keys = Object.keys(merged);
  const trimmed = keys.length > 400 ? Object.fromEntries(keys.slice(-400).map((k) => [k, merged[k]])) : merged;
  return { alerts, state: { ...state, statuses: trimmed } };
}

/** Tell you after 3 failures in a row, once, and again when it recovers. */
export function planHealth(state, ok, reason) {
  const h = { fails: state.health?.fails ?? 0, down: state.health?.down ?? false };
  const alerts = [];
  if (ok) {
    if (h.down) alerts.push({ type: "health_up" });
    h.fails = 0;
    h.down = false;
  } else {
    h.fails += 1;
    if (h.fails >= 3 && !h.down) {
      h.down = true;
      alerts.push({ type: "health_down", count: h.fails, reason });
    }
  }
  return { alerts, state: { ...state, health: h } };
}

/** One reminder at 12 hours and one at 1 hour before the competition closes. */
export function planDeadline(state, now) {
  const left = END_AT - now;
  const sent = new Set(state.deadlineSent ?? []);
  const alerts = [];
  for (const [tag, ms] of [["12h", 12 * 3600_000], ["1h", 3600_000]]) {
    if (left > 0 && left <= ms && !sent.has(tag)) {
      sent.add(tag);
      alerts.push({ type: "deadline" });
    }
  }
  return { alerts, state: { ...state, deadlineSent: [...sent] } };
}

/** The daily summary goes out once per UTC day, from 06:00 UTC (07:00 Lagos). */
export function digestDue(state, now) {
  const d = new Date(now);
  const day = d.toISOString().slice(0, 10);
  return d.getUTCHours() >= 6 && state.digestDay !== day && now < END_AT + 24 * 3600_000 ? day : null;
}
