import { test } from "node:test";
import assert from "node:assert/strict";
import { planMarketAlerts, planResultAlerts, planHealth, planDeadline, digestDue, normalizeMarket } from "../src/diff.js";

const NOW = Date.parse("2026-12-07T10:00:00Z");
const mk = (address, extra = {}) => ({ address, question: `Q ${address}`, status: "open", odds: { yes: 0.5, no: 0.5 }, evidenceCutoffAt: "2026-12-09T10:00:00Z", ...extra });

test("first run: one hello, no flood of 'new market' alerts", () => {
  const p = planMarketAlerts({}, [mk("0xA"), mk("0xB"), mk("0xC")], NOW);
  assert.deepEqual(p.alerts.map((a) => a.type), ["first_run"]);
  assert.equal(p.alerts[0].open, 3);
  assert.equal(p.state.seen.length, 3);
});

test("later run: only a market not seen before is announced, once", () => {
  const first = planMarketAlerts({}, [mk("0xA")], NOW);
  const second = planMarketAlerts(first.state, [mk("0xA"), mk("0xB")], NOW);
  assert.deepEqual(second.alerts.map((a) => [a.type, a.market.address]), [["new_market", "0xb"]]);
  const third = planMarketAlerts(second.state, [mk("0xA"), mk("0xB")], NOW);
  assert.equal(third.alerts.length, 0);
});

test("a new market that is already closed to evidence is not announced", () => {
  const first = planMarketAlerts({}, [mk("0xA")], NOW);
  const p = planMarketAlerts(first.state, [mk("0xA"), mk("0xB", { evidenceOpen: false })], NOW);
  assert.equal(p.alerts.length, 0);
});

test("cutoff warning fires once, within 3 hours, and not for closed or far-off markets", () => {
  const soon = mk("0xS", { evidenceCutoffAt: "2026-12-07T12:00:00Z" });
  const far = mk("0xF", { evidenceCutoffAt: "2026-12-09T12:00:00Z" });
  const past = mk("0xP", { evidenceCutoffAt: "2026-12-07T09:00:00Z" });
  const base = planMarketAlerts({}, [soon, far, past], NOW);
  const types = base.alerts.map((a) => a.type);
  assert.deepEqual(types.sort(), ["cutoff_soon", "first_run"]);
  const again = planMarketAlerts(base.state, [soon, far, past], NOW + 60_000);
  assert.equal(again.alerts.length, 0);
});

test("evidenceOpen from the list wins over the cutoff time", () => {
  assert.equal(normalizeMarket(mk("0xA", { evidenceOpen: false }), NOW).open, false);
  assert.equal(normalizeMarket(mk("0xA", { evidenceOpen: true, evidenceCutoffAt: "2020-01-01T00:00:00Z" }), NOW).open, true);
});

test("results: first run records only, then a final status alerts exactly once", () => {
  const queued = [{ id: "s1", status: "queued", markets: [] }];
  const a = planResultAlerts({}, queued);
  assert.equal(a.alerts.length, 0);
  const judged = [{ id: "s1", status: "judged", markets: [{ verdict: "accepted", bounty: { amount: "1500000", state: "held" } }] }];
  const b = planResultAlerts(a.state, judged);
  assert.equal(b.alerts.length, 1);
  const c = planResultAlerts(b.state, judged);
  assert.equal(c.alerts.length, 0);
});

test("results: an old judged submission seen on the first run is never announced later", () => {
  const old = [{ id: "s0", status: "judged", markets: [] }];
  const a = planResultAlerts({}, old);
  const b = planResultAlerts(a.state, old);
  assert.equal(a.alerts.length + b.alerts.length, 0);
});

test("health: silent for 2 failures, alerts on the 3rd, then once on recovery", () => {
  let s = {};
  let out = [];
  for (let i = 0; i < 2; i++) { const p = planHealth(s, false, "404 not_found"); s = p.state; out.push(...p.alerts); }
  assert.equal(out.length, 0);
  const third = planHealth(s, false, "404 not_found"); s = third.state;
  assert.equal(third.alerts[0].type, "health_down");
  const fourth = planHealth(s, false, "404 not_found"); s = fourth.state;
  assert.equal(fourth.alerts.length, 0);
  const up = planHealth(s, true); 
  assert.equal(up.alerts[0].type, "health_up");
  assert.equal(planHealth(up.state, true).alerts.length, 0);
});

test("deadline reminders: 12h and 1h before the close, once each", () => {
  const t12 = Date.parse("2026-12-11T05:30:00Z");
  const a = planDeadline({}, t12);
  assert.equal(a.alerts.length, 1);
  assert.equal(planDeadline(a.state, t12 + 60_000).alerts.length, 0);
  const t1 = Date.parse("2026-12-11T16:10:00Z");
  const b = planDeadline(a.state, t1);
  assert.equal(b.alerts.length, 1);
  assert.equal(planDeadline(b.state, Date.parse("2026-12-11T18:00:00Z")).alerts.length, 0);
  assert.equal(planDeadline({}, Date.parse("2026-12-08T00:00:00Z")).alerts.length, 0);
});

test("daily digest: from 06:00 UTC, once per day", () => {
  assert.equal(digestDue({}, Date.parse("2026-12-07T05:59:00Z")), null);
  assert.equal(digestDue({}, Date.parse("2026-12-07T06:00:00Z")), "2026-12-07");
  assert.equal(digestDue({ digestDay: "2026-12-07" }, Date.parse("2026-12-07T09:00:00Z")), null);
  assert.equal(digestDue({ digestDay: "2026-12-07" }, Date.parse("2026-12-08T06:30:00Z")), "2026-12-08");
});
