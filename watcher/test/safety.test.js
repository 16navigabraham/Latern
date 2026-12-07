import { test } from "node:test";
import assert from "node:assert/strict";
import { createDelphi, DelphiError } from "../src/delphi.js";
import { createNotifier } from "../src/telegram.js";
import { fmt, usdc, lagos } from "../src/format.js";
import { createTelegram } from "../src/tg.js";

const KEY = "SECRETKEY_abcdef0123456789";
const cfg = { apiKey: KEY, evidenceUrl: "https://delphi.fyi/v1", siteUrl: "https://competition.delphi.fyi", agentId: "Lantern" };

function recorder(responder) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return responder(url, init); };
  return { calls, fn };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("only GET requests are ever made, and the key goes only to the evidence API", async () => {
  const r = recorder((url) => (url.endsWith("markets.json") ? json([]) : url.includes("/submissions") ? json({ items: [] }) : json({ submitsLeftThisHour: 5 })));
  const d = createDelphi(cfg, r.fn);
  await d.markets(); await d.limits(); await d.submissions();
  assert.ok(r.calls.every((c) => c.init.method === "GET"));
  const market = r.calls.find((c) => c.url.endsWith("markets.json"));
  assert.equal(market.init.headers.Authorization, undefined, "the public market list gets no key");
  assert.ok(r.calls.filter((c) => c !== market).every((c) => c.init.headers.Authorization === `Bearer ${KEY}`));
  assert.ok(r.calls.every((c) => c.init.headers["User-Agent"]));
});

test("markets.json can be a list or { markets: [...] }", async () => {
  assert.equal((await createDelphi(cfg, recorder(() => json([{ a: 1 }])).fn).markets()).length, 1);
  assert.equal((await createDelphi(cfg, recorder(() => json({ markets: [{ a: 1 }, { a: 2 }] })).fn).markets()).length, 2);
});

test("an API error never carries the response body or the key", async () => {
  const d = createDelphi(cfg, recorder(() => new Response(`<html>${KEY} echoed back</html>`, { status: 403 })).fn);
  await assert.rejects(d.limits(), (e) => e instanceof DelphiError && e.status === 403 && e.code === "html_response" && !e.message.includes(KEY));
  const d2 = createDelphi(cfg, recorder(() => json({ error: { code: "not_found", message: `nope ${KEY}` } }, 404)).fn);
  await assert.rejects(d2.limits(), (e) => e.code === "not_found" && !e.message.includes(KEY));
});

test("telegram: sends only to the admin chat; logs never contain the bot token", async () => {
  const TOKEN = "123456:BOTSECRET";
  const logs = [];
  const r = recorder(() => new Response("{}", { status: 500 }));
  const notify = createNotifier({ token: TOKEN, adminId: "42" }, r.fn, (m) => logs.push(m));
  await notify("hello");
  assert.equal(JSON.parse(r.calls[0].init.body).chat_id, "42");
  assert.ok(logs.length > 0 && logs.every((l) => !l.includes(TOKEN)));
  const throwing = createNotifier({ token: TOKEN, adminId: "42" }, async () => { throw new Error(`boom https://api.telegram.org/bot${TOKEN}/sendMessage`); }, (m) => logs.push(m));
  await throwing("x");
  assert.ok(logs.every((l) => !l.includes(TOKEN)));
});

test("telegram: a refusal logs Telegram's reason, still without the token", async () => {
  const TOKEN = "123456:BOTSECRET";
  const logs = [];
  const r = recorder(() => json({ ok: false, description: "Bad Request: chat not found" }, 400));
  await createNotifier({ token: TOKEN, adminId: "42" }, r.fn, (m) => logs.push(m))("hello");
  assert.match(logs[0], /400 Bad Request: chat not found/);
  const echo = recorder(() => json({ description: `bad token ${TOKEN}` }, 401));
  const logs2 = [];
  await createNotifier({ token: TOKEN, adminId: "42" }, echo.fn, (m) => logs2.push(m))("x");
  assert.ok(!logs2[0].includes(TOKEN));
});

test("telegram: with no token it logs and sends nothing", async () => {
  const logs = [];
  const r = recorder(() => json({}));
  const ok = await createNotifier({ token: "", adminId: "" }, r.fn, (m) => logs.push(m))("hi");
  assert.equal(ok, false);
  assert.equal(r.calls.length, 0);
  assert.equal(logs.length, 1);
});

test("formatting: USDC amounts and Lagos time", () => {
  assert.equal(usdc("1500000"), "1.5");
  assert.equal(usdc("250000"), "0.25");
  assert.equal(usdc("0"), "0");
  assert.equal(usdc(null), "0");
  assert.equal(usdc("junk"), "?");
  assert.equal(lagos(Date.parse("2026-12-11T17:00:00Z")), "11 Dec 18:00");
});

test("a result message shows what you sent, the verdict, the reward and a plain-language zero-pay reason", () => {
  const text = fmt({ type: "result", submission: { id: "abcdef123456", status: "judged", note: "As of 2026-12-05: entry 42 is active.", markets: [{ verdict: "accepted", bounty: { amount: "0", state: "none" }, zeroPayReason: "below_minimum", settlementUpTo: "2500000", reason: "Moved the forecast too little." }] } });
  assert.match(text, /abcdef12/);
  assert.match(text, /You sent: As of 2026-12-05/);
  assert.match(text, /moved the forecast too little to pay/);
  assert.match(text, /Do not resend/);
  assert.match(text, /Can still earn up to 2\.5 USDC/);
  assert.match(text, /accepted/);
  assert.doesNotMatch(fmt({ type: "result", submission: { id: "z", status: "judged", markets: [{ verdict: "accepted", settlementUpTo: "0" }] } }), /Can still earn/);
});

test("telegram: registers the slash-command menu, only through the bot token's own API", async () => {
  const r = recorder(() => json({ ok: true, result: true }));
  const tg = createTelegram({ token: "TOK", adminId: "42" }, r.fn, () => {});
  await tg.setCommands([{ command: "status", description: "What is going on" }]);
  assert.equal(r.calls[0].url, "https://api.telegram.org/botTOK/setMyCommands");
  assert.deepEqual(JSON.parse(r.calls[0].init.body), { commands: [{ command: "status", description: "What is going on" }] });
});
