import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgent, runBot } from "../src/agent.js";
import { createTelegram } from "../src/tg.js";
import { decideSubmit, createWriter, idempotencyKey } from "../src/submit.js";

const NOW = Date.parse("2026-12-07T10:00:00Z"); // 11:00 Lagos, inside scouting hours
const ADMIN = "42";
const SOURCE = "https://register.example.gov/entry/42";
const GOOD = { found: true, fact: "The register shows entry 42 was updated on 2026-12-05 to status active.", date: "2026-12-05", source_url: SOURCE, publisher: "Example Regulator", quote: "Entry 42 status changed to active on 5 December 2026 by order of the board.", why: "Active status satisfies the resolution criteria.", direction: "yes" };
const PAGE = "<html><body><p>Entry 42 status changed to active on 5 December 2026 by order of the board.</p></body></html>";
const market = (address, extra = {}) => ({ address, question: `Will ${address} happen?`, status: "open", odds: { yes: 0.5, no: 0.5 }, evidenceCutoffAt: "2026-12-10T10:00:00Z", dataSources: [], listedAt: "2026-12-06T00:00:00Z", ...extra });

function setup({ markets = [market("0xaaa")], termsAccepted = true, entry = { canSubmit: true, remainingOnMarket: 3 }, limits = { submitsLeftThisHour: 5, standing: { tier: "standard" } }, metaReply, state = {}, cfgOver = {} } = {}) {
  const calls = { meta: 0, submit: [], accept: [], sent: [], edits: [], answers: [] };
  const store = { state: { ...state }, save() {} };
  let accepted = termsAccepted;
  const base = createTelegram({ token: "TOKEN", adminId: ADMIN }, async () => new Response("{}"));
  let mid = 100;
  const tg = {
    ...base,
    send: async (text, buttons) => { calls.sent.push({ text, buttons }); return { message_id: ++mid }; },
    edit: async (id, text, buttons) => { calls.edits.push({ id, text, buttons }); },
    answer: async (id, text) => { calls.answers.push(text); },
  };
  const agent = createAgent({
    cfg: { scoutFromUtc: 5, scoutToUtc: 21, maxPending: 3, metaMaxPerDay: 24, ...cfgOver },
    store,
    delphi: { markets: async () => markets, limits: async () => limits },
    meta: { research: async () => { calls.meta++; if (metaReply instanceof Error) throw metaReply; return metaReply ?? { text: JSON.stringify(GOOD), citations: [{ url: SOURCE }], results: [] }; } },
    writer: {
      terms: async () => ({ version: "v1", url: "https://terms.example/v1", acceptedAt: accepted ? "2026-12-01" : null }),
      entryState: async () => entry,
      acceptTerms: async (v) => { calls.accept.push(v); accepted = true; },
      submit: async (p) => { calls.submit.push(p); return { id: "abcdef123456", status: "queued" }; },
    },
    tg,
    fetchText: async () => ({ url: SOURCE, text: PAGE }),
    now: () => NOW,
    log: () => {},
  });
  return { agent, store, calls };
}
const cb = (data, from = ADMIN) => ({ update_id: 1, callback_query: { id: "cb1", data, from: { id: Number(from) }, message: { chat: { id: Number(from) } } } });
const msg = (text, from = ADMIN) => ({ update_id: 2, message: { text, from: { id: Number(from) }, chat: { id: Number(from) } } });
const draftId = (calls) => calls.sent.find((s) => s.buttons).buttons[0][0].callback_data.split(":")[1];

test("scouting makes a draft with Approve/Skip buttons and submits NOTHING", async () => {
  const { agent, calls } = setup();
  const report = await agent.scoutOnce();
  assert.match(report, /draft sent to you/);
  const d = calls.sent.find((s) => s.buttons);
  assert.match(d.text, /NOTE THAT WILL BE SUBMITTED/);
  assert.match(d.text, new RegExp(SOURCE.replace(/[.]/g, "\\.")));
  assert.equal(d.buttons[0].length, 2);
  assert.equal(calls.submit.length, 0);
});

test("Approve submits exactly once: note, one link, the market, a stable idempotency key; a second tap does not resubmit", async () => {
  const { agent, calls, store } = setup();
  await agent.scoutOnce();
  const id = draftId(calls);
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 1);
  const s = calls.submit[0];
  assert.equal(s.marketAddress, "0xaaa");
  assert.equal(s.link, SOURCE);
  assert.match(s.note, /^As of 2026-12-05:/);
  assert.equal(s.key, idempotencyKey("0xaaa", s.note));
  assert.equal(store.state.counts["0xaaa"], 1);
  assert.equal(store.state.directions["0xaaa"], "yes");
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 1, "double tap");
  assert.match(calls.answers.at(-1), /Already submitted/);
});

test("Skip never submits", async () => {
  const { agent, calls, store } = setup();
  await agent.scoutOnce();
  const id = draftId(calls);
  await agent.handleUpdate(cb(`no:${id}`));
  assert.equal(calls.submit.length, 0);
  assert.equal(store.state.drafts[id].status, "skipped");
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 0, "cannot approve after skip");
});

test("terms not accepted: Approve is refused and the draft waits; /accept needs the exact version and a human message", async () => {
  const { agent, calls, store } = setup({ termsAccepted: false });
  await agent.scoutOnce();
  const id = draftId(calls);
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 0);
  assert.equal(store.state.drafts[id].status, "pending");
  assert.match(calls.edits.at(-1).text, /terms are not accepted/i);
  await agent.handleUpdate(msg("/terms"));
  assert.match(calls.sent.at(-1).text, /terms\.example\/v1/);
  assert.equal(calls.accept.length, 0, "showing the terms never accepts them");
  await agent.handleUpdate(msg("/accept wrong"));
  await agent.handleUpdate(msg("/accept"));
  assert.equal(calls.accept.length, 0);
  await agent.handleUpdate(msg("/accept v1"));
  assert.deepEqual(calls.accept, ["v1"]);
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 1);
});

test("anyone other than the admin is ignored: no reply, no submit, no terms", async () => {
  const { agent, calls } = setup({ termsAccepted: false });
  await agent.scoutOnce();
  const id = draftId(calls);
  const before = calls.sent.length;
  await agent.handleUpdate(cb(`ok:${id}`, "999"));
  await agent.handleUpdate(msg("/accept v1", "999"));
  await agent.handleUpdate(msg("/scout", "999"));
  assert.equal(calls.submit.length, 0);
  assert.equal(calls.accept.length, 0);
  assert.equal(calls.sent.length, before);
  assert.equal(calls.meta, 1, "no extra research was triggered");
});

test("a message in a group that merely contains the admin's id as sender is not trusted", async () => {
  const { agent, calls } = setup({ termsAccepted: false });
  await agent.handleUpdate({ update_id: 3, message: { text: "/accept v1", from: { id: 42 }, chat: { id: -1001 } } });
  assert.equal(calls.accept.length, 0);
});

test("the pre-submit gate blocks when the slot is gone, the hour is used up, or the tier is restricted", async () => {
  const noSlot = setup({ entry: { canSubmit: false, reason: "market_closed", remainingOnMarket: 0 } });
  await noSlot.agent.scoutOnce();
  await noSlot.agent.handleUpdate(cb(`ok:${draftId(noSlot.calls)}`));
  assert.equal(noSlot.calls.submit.length, 0);
  assert.match(noSlot.calls.edits.at(-1).text, /cannot_submit:market_closed/);

  const hour = setup({ limits: { submitsLeftThisHour: 0 } });
  await hour.agent.scoutOnce();
  await hour.agent.handleUpdate(cb(`ok:${draftId(hour.calls)}`));
  assert.equal(hour.calls.submit.length, 0);

  const restricted = setup({ limits: { submitsLeftThisHour: 5, standing: { tier: "Restricted" } }, state: { counts: { "0xaaa": 1 } } });
  assert.equal(decideSubmit({ now: NOW, terms: { acceptedAt: "x" }, entry: { canSubmit: true, remainingOnMarket: 2 }, limits: { standing: { tier: "restricted" } }, localCount: 1 }).reason, "restricted_tier_one_per_market");
});

test("decideSubmit: closed competition, three used, both sides", () => {
  const ok = { now: NOW, terms: { acceptedAt: "x" }, entry: { canSubmit: true, remainingOnMarket: 3 }, limits: { submitsLeftThisHour: 4 }, localCount: 0 };
  assert.equal(decideSubmit(ok).ok, true);
  assert.equal(decideSubmit({ ...ok, now: Date.parse("2026-12-11T17:00:00Z") }).reason, "competition_closed");
  assert.equal(decideSubmit({ ...ok, localCount: 3 }).reason, "three_per_market_used");
  assert.equal(decideSubmit({ ...ok, direction: "no", existingDirection: "yes" }).reason, "would_submit_both_sides");
  assert.equal(decideSubmit({ ...ok, terms: { acceptedAt: null } }).reason, "terms_not_accepted");
});

test("limits on scouting: draft cap, daily research cap, pause, hours, and a market with 3 used is skipped", async () => {
  const full = setup({ state: { drafts: { a: { status: "pending", createdAt: NOW }, b: { status: "pending", createdAt: NOW }, c: { status: "pending", createdAt: NOW } } } });
  assert.match(await full.agent.scoutOnce(), /waiting for you/);
  assert.equal(full.calls.meta, 0);

  const capped = setup({ cfgOver: { metaMaxPerDay: 1 }, markets: [market("0xaaa"), market("0xbbb")] });
  await capped.agent.scoutOnce();
  assert.equal(capped.calls.meta, 1);
  assert.match(await capped.agent.scoutOnce({ force: true }), /cap/);

  const paused = setup({ state: { paused: true } });
  assert.equal(await paused.agent.scoutOnce(), "Paused.");
  const night = setup({ cfgOver: { scoutFromUtc: 12, scoutToUtc: 20 } });
  assert.equal(await night.agent.scoutOnce(), "Outside scouting hours.");
  assert.equal(night.calls.meta, 0);

  const used = setup({ state: { counts: { "0xaaa": 3 } } });
  assert.match(await used.agent.scoutOnce(), /No market qualifies/);
  assert.equal(used.calls.meta, 0);
});

test("a failing or empty model call makes no draft and does not crash", async () => {
  const boom = setup({ metaReply: new Error("meta api 500") });
  assert.match(await boom.agent.scoutOnce(), /research failed/);
  assert.equal(boom.calls.sent.filter((s) => s.buttons).length, 0);
  const none = setup({ metaReply: { text: '{"found": false}', citations: [], results: [] } });
  assert.match(await none.agent.scoutOnce(), /model_found_nothing/);
  assert.equal(none.store.state.rejects.model_found_nothing, 1);
});

test("a fabricated quote never reaches you", async () => {
  const fake = { text: JSON.stringify({ ...GOOD, quote: "The board unanimously revoked entry 42 on 6 December 2026 amid scandal." }), citations: [{ url: SOURCE }], results: [] };
  const { agent, calls } = setup({ metaReply: fake });
  assert.match(await agent.scoutOnce(), /quote_not_on_page/);
  assert.equal(calls.sent.filter((s) => s.buttons).length, 0);
});

test("drafts expire after 12 hours and a half-approved draft is recovered", async () => {
  const { agent, store } = setup({ state: { drafts: { old: { id: "old", status: "pending", createdAt: NOW - 13 * 3600_000 }, stuck: { id: "stuck", status: "approving", approvingAt: NOW - 11 * 60_000, createdAt: NOW } } } });
  agent.expireDrafts();
  assert.equal(store.state.drafts.old.status, "expired");
  assert.equal(store.state.drafts.stuck.status, "pending");
});

test("the writer sends a multipart note + links[] + marketAddress with an idempotency key, only to the evidence API", async () => {
  const seen = [];
  const fetchFn = async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ id: "s1", status: "queued" }), { status: 202 }); };
  const w = createWriter({ apiKey: "SECRET", evidenceUrl: "https://delphi.fyi/v1", agentId: "Lantern" }, fetchFn);
  await w.submit({ marketAddress: "0xabc", note: "N", link: "https://x.example/p", key: "KEY1" });
  const r = seen[0];
  assert.equal(r.url, "https://delphi.fyi/v1/submissions");
  assert.equal(r.init.method, "POST");
  assert.equal(r.init.body.get("note"), "N");
  assert.equal(r.init.body.get("links[]"), "https://x.example/p");
  assert.equal(r.init.body.get("marketAddress"), "0xabc");
  assert.equal(r.init.headers["Idempotency-Key"], "KEY1");
  assert.equal(r.init.headers.Authorization, "Bearer SECRET");
  assert.ok(r.init.headers["User-Agent"] && r.init.headers["X-Agent-Id"] === "Lantern");
  await w.acceptTerms("v1");
  assert.equal(seen[1].url, "https://delphi.fyi/v1/terms/acceptance");
  assert.equal(seen[1].init.body, JSON.stringify({ termsVersion: "v1" }));
});

test("the writer's errors never carry the response body or the key", async () => {
  const w = createWriter({ apiKey: "SECRET", evidenceUrl: "https://delphi.fyi/v1", agentId: "L" }, async () => new Response("<html>SECRET echoed</html>", { status: 403 }));
  await assert.rejects(w.submit({ marketAddress: "0x1", note: "n", link: "https://x.example", key: "k" }), (e) => e.code === "html_response" && !e.message.includes("SECRET"));
});

test("the bot loop saves its offset, survives a handler error, and stops when told", async () => {
  const store = { state: {}, save() {} };
  const batches = [[{ update_id: 10 }, { update_id: 11 }], null, [{ update_id: 12 }]];
  let stop = false;
  const seen = [];
  const tg = { updates: async (offset) => { seen.push(offset); const b = batches.shift(); if (!batches.length) stop = true; return b; } };
  const handled = [];
  await runBot({ tg, store, handle: async (u) => { handled.push(u.update_id); if (u.update_id === 10) throw new Error("boom"); }, log: () => {}, sleep: async () => {}, shouldStop: () => stop });
  assert.deepEqual(handled, [10, 11, 12]);
  assert.equal(store.state.tgOffset, 13);
  assert.deepEqual(seen, [0, 12, 12]);
});

test("/status never prints a secret and reports progress toward the prize minimum", async () => {
  const { agent, calls } = setup({ state: { counts: { "0xa": 2, "0xb": 1 } } });
  await agent.handleUpdate(msg("/status"));
  const t = calls.sent.at(-1).text;
  assert.match(t, /3 across 2 market/);
  assert.match(t, /prizes need 10 across 3/);
  assert.ok(!/TOKEN|SECRET|Bearer/.test(t));
});

test("/scout returns at once (the Telegram loop is never blocked) and reports when done; a second run is refused while one is going", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const store = { state: {}, save() {} };
  const sent = [];
  const base = createTelegram({ token: "TOKEN", adminId: ADMIN }, async () => new Response("{}"));
  const tg = { ...base, send: async (t, b) => { sent.push(t); return { message_id: 1 }; }, edit: async () => {}, answer: async () => {} };
  const a = createAgent({
    cfg: { scoutFromUtc: 5, scoutToUtc: 21, maxPending: 3, metaMaxPerDay: 24 },
    store,
    delphi: { markets: async () => [market("0xaaa")], limits: async () => ({ submitsLeftThisHour: 5 }) },
    meta: { research: async () => { await gate; return { text: '{"found": false}', citations: [], results: [] }; } },
    writer: { terms: async () => ({ version: "v1", acceptedAt: "x" }), entryState: async () => ({ canSubmit: true, remainingOnMarket: 3 }), submit: async () => ({}), acceptTerms: async () => {} },
    tg,
    fetchText: async () => ({ url: SOURCE, text: PAGE }),
    now: () => NOW,
    log: () => {},
  });
  await a.handleUpdate(msg("/scout"));          // resolves immediately although research is still running
  assert.match(sent.at(-1), /Researching now/);
  await a.handleUpdate(msg("/scout"));          // second one while the first is running
  assert.match(sent.at(-1), /already in progress/);
  assert.match(await a.scoutOnce(), /already in progress/);
  release();
  await new Promise((r) => setTimeout(r, 30));
  assert.match(sent.at(-1), /model_found_nothing/);
});

test("after a refused Approve the draft keeps its note AND its buttons, and /drafts shows it again so it can be approved after /accept", async () => {
  const { agent, calls, store } = setup({ termsAccepted: false });
  await agent.scoutOnce();
  const id = draftId(calls);
  await agent.handleUpdate(cb(`ok:${id}`));
  const edit = calls.edits.at(-1);
  assert.match(edit.text, /NOTE THAT WILL BE SUBMITTED/);
  assert.match(edit.text, /terms are not accepted/i);
  assert.ok(edit.buttons && edit.buttons[0].length === 2, "buttons are kept");
  assert.equal(store.state.drafts[id].status, "pending");

  await agent.handleUpdate(msg("/accept v1"));
  await agent.handleUpdate(msg("/drafts"));
  const again = calls.sent.at(-1);
  assert.match(again.text, /NOTE THAT WILL BE SUBMITTED/);
  assert.ok(again.buttons);
  await agent.handleUpdate(cb(`ok:${id}`));
  assert.equal(calls.submit.length, 1);
  assert.match(calls.edits.at(-1).text, /^SUBMITTED/);
  assert.equal(calls.edits.at(-1).buttons, undefined, "no buttons after it is sent");
});

test("a draft created before this fix (no stored cutoff) can still be re-shown", async () => {
  const old = { id: "e4f9f0", market: "0xaaa", question: "Will it?", yes: 0.5, direction: "yes", link: SOURCE, note: "As of 2026-12-05: x", hash: "h", createdAt: NOW, status: "pending", key: "k", messageId: 5 };
  const { agent, calls } = setup({ state: { drafts: { e4f9f0: old } } });
  await agent.handleUpdate(msg("/drafts"));
  assert.match(calls.sent.at(-1).text, /Cutoff: unknown/);
  assert.ok(calls.sent.at(-1).buttons);
});

test("what we submitted is remembered (last 3) and fed back into the next research prompt for that market", async () => {
  const { agent, calls, store } = setup();
  const s2 = setup();
  s2.store.state.sent = { "0xaaa": ["An earlier fact we already sent."] };
  let seen = "";
  const a = createAgent({
    cfg: { scoutFromUtc: 5, scoutToUtc: 21, maxPending: 3, metaMaxPerDay: 24 },
    store: s2.store,
    delphi: { markets: async () => [market("0xaaa")], limits: async () => ({ submitsLeftThisHour: 5 }) },
    meta: { research: async (prompt) => { seen = prompt; return { text: '{"found": false}', citations: [], results: [] }; } },
    writer: { terms: async () => ({ version: "v1", acceptedAt: "x" }), entryState: async () => ({ canSubmit: true, remainingOnMarket: 3 }), submit: async () => ({}), acceptTerms: async () => {} },
    tg: { ...createTelegram({ token: "T", adminId: ADMIN }, async () => new Response("{}")), send: async () => ({ message_id: 1 }), edit: async () => {}, answer: async () => {} },
    fetchText: async () => ({ url: SOURCE, text: PAGE }),
    now: () => NOW,
    log: () => {},
  });
  await a.scoutOnce();
  assert.match(seen, /An earlier fact we already sent\./);
  // and approving records the fact
  await agent.scoutOnce();
  await agent.handleUpdate(cb(`ok:${draftId(calls)}`));
  assert.equal(store.state.sent["0xaaa"].length, 1);
  assert.match(store.state.sent["0xaaa"][0], /entry 42/i);
});

test("every draft shows a plain checklist and a suggestion above the note", async () => {
  const { agent, calls } = setup();
  await agent.scoutOnce();
  const t = calls.sent.find((x) => x.buttons).text;
  assert.match(t, /QUICK CHECK \(\d of \d\)/);
  assert.match(t, /My suggestion:/);
  assert.match(t, /Hints only/);
  assert.ok(t.indexOf("QUICK CHECK") < t.indexOf("NOTE THAT WILL BE SUBMITTED"));
});

test("/market shows the fields and raw data of one open market, skipping closed ones", async () => {
  const { agent, calls } = setup({ markets: [market("0xclosed", { evidenceOpen: false }), market("0xopen", { resolutionCriteria: "Resolves YES if REData shows 33000 or more." })] });
  await agent.handleUpdate(msg("/market"));
  const t = calls.sent.at(-1).text;
  assert.match(t, /Fields: .*resolutionCriteria/);
  assert.match(t, /0xopen/);
  assert.doesNotMatch(t, /0xclosed/);
});

test("a draft the quick-check says to skip is dropped quietly: you are not shown it, and its fact is not retried", async () => {
  const weak = { ...GOOD, source_url: "https://blog.example.com/p", date: "2026-11-20", fact: "Some general background with no figures at all about the topic.", quote: "Entry 42 status changed to active on 5 December 2026 by order of the board." };
  const { agent, calls, store } = setup({ metaReply: { text: JSON.stringify(weak), citations: [{ url: "https://blog.example.com/p" }], results: [] }, markets: [market("0xaaa", { question: "Will Brighton Cabinet approve the Withdean pool?" })] });
  // the page the fake fetch returns carries the quote, so it passes the fact-check, but the quick check should fail it
  const report = await agent.scoutOnce();
  assert.match(report, /dropped quietly/);
  assert.equal(calls.sent.filter((x) => x.buttons).length, 0);
  assert.equal(store.state.rejects.low_quick_check, 1);
  assert.equal((store.state.factHashes ?? []).length, 1);
  assert.equal(Object.keys(store.state.drafts ?? {}).length, 0);
});

test("a good draft still reaches you and shows its category", async () => {
  const { agent, calls } = setup({ markets: [market("0xaaa", { categoryLabel: "Votes and government" })] });
  await agent.scoutOnce();
  const t = calls.sent.find((x) => x.buttons).text;
  assert.match(t, /\[Votes and government\]/);
});

test("summarizeScout: one short line after real research, silence otherwise", async () => {
  const { summarizeScout } = await import("../src/agent.js");
  assert.equal(summarizeScout("Outside scouting hours."), null);
  assert.equal(summarizeScout("No market qualifies right now (open, 20-80% odds, 2h+ before cutoff, slots left)."), null);
  assert.equal(summarizeScout("2 drafts are waiting for you. Approve or skip them first."), null);
  const r = summarizeScout("Will A happen?: draft sent to you\nWill B happen?: rejected by the fact-check (quote_not_on_page)\nWill C happen?: data scout: no draft (forecast_stale)");
  assert.equal(r, "Scout ran: 3 market(s) looked at, 1 draft(s) sent to you, 2 dropped or rejected.");
});

test("summarizeScout: markets skipped because they were already handled do not count as research", async () => {
  const { summarizeScout } = await import("../src/agent.js");
  assert.equal(summarizeScout("Will A?: data scout: already submitted on this market"), null);
  assert.equal(summarizeScout("Will A?: data scout: a draft is already waiting"), null);
  assert.equal(summarizeScout("Will A?: data scout: already submitted on this market\nWill B?: data scout: no draft (forecast_stale)"), "Scout ran: 1 market(s) looked at, 0 draft(s) sent to you, 1 dropped or rejected.");
});
