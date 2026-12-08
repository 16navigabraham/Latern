import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { matchDataSource, runDataSource, parseK8sScheduleRow } from "../src/datascout.js";
import { safeFetchAllowedText } from "../src/safefetch.js";
import { rateDraft, composeNote, precheckDraft } from "../src/scout.js";

const SCHEDULE = fs.readFileSync(new URL("./fixtures/k8s-release-1.38-schedule.md", import.meta.url), "utf8"); // real rows from kubernetes/sig-release
const Q = "Will Kubernetes v1.38.0-rc.1 be published as a GitHub release by Dec 10, 2026 06:00 UTC?";
const market = { address: "0xk", question: Q, dataSources: ["https://github.com/kubernetes/kubernetes/releases"] };
const NOW = Date.parse("2026-12-08T10:00:00Z");
const fetchText = async () => SCHEDULE;

test("k8s: parses the planned day of a release from the real schedule table", () => {
  assert.equal(parseK8sScheduleRow(SCHEDULE, "v1.38.0-rc.1"), Date.UTC(2026, 11, 9));
  assert.equal(parseK8sScheduleRow(SCHEDULE, "v1.38.0-alpha.1"), Date.UTC(2026, 8, 23));
  assert.equal(parseK8sScheduleRow(SCHEDULE, "v1.38.0-rc.9"), null);
});

test("k8s: only a 'published as a GitHub release by <time>' Kubernetes question matches", () => {
  const m = matchDataSource(market);
  assert.equal(m.source.id, "k8s-release-schedule");
  assert.equal(m.params.tag, "v1.38.0-rc.1");
  assert.equal(m.params.deadline, Date.UTC(2026, 11, 10, 6, 0));
  assert.equal(matchDataSource({ address: "0x1", question: "Will Drupal 12.0.0 stable be published on drupal.org by Dec 10, 2026 12:00 UTC?" }), null);
});

test("k8s: planned a day before the deadline gives a YES draft that says it is a schedule", async () => {
  const r = await runDataSource(matchDataSource(market), { fetchText, now: NOW });
  assert.equal(r.draft.direction, "yes");
  assert.match(r.draft.fact, /SCHEDULE, not a confirmation/);
  assert.match(r.draft.fact, /2026-12-09/);
  assert.equal(r.draft.quote, "Kubernetes v1.38 Release Information ... v1.38.0-rc.1 released | Branch Manager | Wednesday 9th December 2026 | week 15");
  assert.ok(SCHEDULE.includes("Kubernetes v1.38 Release Information"), "the title is really on the page");
  assert.ok(SCHEDULE.replace(/\s+/g, " ").includes("v1.38.0-rc.1 released | Branch Manager | Wednesday 9th December 2026"), "the quote is really on the page");
  assert.equal(r.draft.source_url, "https://raw.githubusercontent.com/kubernetes/sig-release/master/releases/release-1.38/README.md");
  const note = composeNote(r.draft);
  assert.match(note, /can slip/);
  const q = rateDraft({ note, fact: r.draft.fact, link: r.draft.source_url, question: Q, quote: r.draft.quote, official: true }, "2026-12-08");
  assert.equal(q.checks.every((c) => c.ok), true, JSON.stringify(q.checks));
});

test("k8s: planned after the deadline gives NO; too close, missing row, past deadline or a fetch error gives no draft", async () => {
  const late = { ...market, question: "Will Kubernetes v1.38.0 be published as a GitHub release by Dec 10, 2026 06:00 UTC?" };
  const no = await runDataSource(matchDataSource(late), { fetchText, now: NOW }); // planned Dec 16
  assert.equal(no.draft.direction, "no");
  const close = { ...market, question: "Will Kubernetes v1.38.0-rc.1 be published as a GitHub release by Dec 9, 2026 20:00 UTC?" };
  assert.deepEqual(await runDataSource(matchDataSource(close), { fetchText, now: NOW }), { skip: "too_close_to_call" });
  const none = { ...market, question: "Will Kubernetes v1.38.0-rc.7 be published as a GitHub release by Dec 10, 2026 06:00 UTC?" };
  assert.deepEqual(await runDataSource(matchDataSource(none), { fetchText, now: NOW }), { skip: "no_schedule_row" });
  assert.deepEqual(await runDataSource(matchDataSource(market), { fetchText, now: Date.parse("2026-12-10T07:00:00Z") }), { skip: "target_time_passed" });
  const err = await runDataSource(matchDataSource(market), { fetchText: async () => { throw new Error("http_503"); }, now: NOW });
  assert.match(err.skip, /fetch_failed:http_503/);
});

test("k8s: a draft built from a page the market already lists is refused as priced in", async () => {
  const listed = { ...market, dataSources: ["https://raw.githubusercontent.com/kubernetes/sig-release/master/releases/release-1.38/README.md"] };
  const r = await runDataSource(matchDataSource(listed), { fetchText, now: NOW });
  assert.equal(precheckDraft({ draft: r.draft, market: listed, state: {} }).reason, "source_already_listed_for_market");
});

test("safeFetchAllowedText: https, allow-listed host, text only, no redirects, size capped", async () => {
  const allow = new Set(["raw.githubusercontent.com"]);
  const ok = { ok: true, status: 200, headers: new Headers({ "content-type": "text/plain; charset=utf-8" }), arrayBuffer: async () => new TextEncoder().encode("hello").buffer };
  const lookup = async () => [{ address: "140.82.112.3", family: 4 }];
  assert.equal(await safeFetchAllowedText("https://raw.githubusercontent.com/a/b/c.md", { allowHosts: allow, fetchFn: async () => ok, lookup }), "hello");
  await assert.rejects(safeFetchAllowedText("https://evil.example.com/x", { allowHosts: allow, fetchFn: async () => ok, lookup }), /host_not_allowed/);
  await assert.rejects(safeFetchAllowedText("http://raw.githubusercontent.com/x", { allowHosts: allow, fetchFn: async () => ok, lookup }), /bad_scheme|host_not_allowed/);
  await assert.rejects(safeFetchAllowedText("https://raw.githubusercontent.com/x", { allowHosts: allow, fetchFn: async () => ({ ...ok, ok: false, status: 302 }), lookup }), /http_302/);
  await assert.rejects(safeFetchAllowedText("https://raw.githubusercontent.com/x", { allowHosts: allow, fetchFn: async () => ({ ...ok, headers: new Headers({ "content-type": "application/pdf" }) }), lookup }), /not_text/);
});

test("a data draft is identified by what it says: only a changed context line is not a new fact", async () => {
  const { precheckDraft, factHash } = await import("../src/scout.js");
  const d1 = { fact: "forecast 15.6 ft ... latest observed 14.94 ft", identity: "nws-gauge|VCKM6|2026-12-09T12:00:00Z|2026-12-07T16:24:00Z|15.6", direction: "yes", source_url: "https://api.water.noaa.gov/x" };
  const d2 = { ...d1, fact: "forecast 15.6 ft ... latest observed 15.04 ft" };
  const m = { address: "0xv", dataSources: [] };
  const first = precheckDraft({ draft: d1, market: m, state: {} });
  assert.equal(first.ok, true);
  assert.equal(precheckDraft({ draft: d2, market: m, state: { factHashes: [first.hash] } }).reason, "already_drafted");
  const reissued = { ...d1, identity: "nws-gauge|VCKM6|2026-12-09T12:00:00Z|2026-12-08T04:24:00Z|15.9" };
  assert.equal(precheckDraft({ draft: reissued, market: m, state: { factHashes: [first.hash] } }).ok, true);
});
