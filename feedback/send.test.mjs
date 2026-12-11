import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReport, buildPayload, run } from "./send.mjs";

const WALLET = "0x" + "ab".repeat(20);
const KEY = "test-key-should-never-appear-in-output";

test("parseReport splits the title from the text", () => {
  assert.deepEqual(parseReport("title: Hello\n\nBody line.\n"), { title: "Hello", text: "Body line." });
  assert.throws(() => parseReport("no title here"));
});

test("buildPayload checks wallet, title and text limits", () => {
  assert.equal(buildPayload({ title: "t", text: "x", wallet: WALLET }).area, "other");
  assert.throws(() => buildPayload({ title: "t", text: "x", wallet: "0x123" }), /wallet/);
  assert.throws(() => buildPayload({ title: "t".repeat(121), text: "x", wallet: WALLET }), /title/);
  assert.throws(() => buildPayload({ title: "t", text: "x".repeat(4001), wallet: WALLET }), /text/);
  assert.throws(() => buildPayload({ title: "t", text: "x", wallet: WALLET, area: "nope" }), /area/);
});

test("the shipped report parses and fits Delphi's limits", async () => {
  const { readFileSync } = await import("node:fs");
  const r = parseReport(readFileSync(new URL("./end-of-run.md", import.meta.url), "utf8"));
  buildPayload({ ...r, wallet: WALLET });
});

function server(existing) {
  const calls = [];
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, key: req.headers["x-api-key"], auth: req.headers.authorization, body });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") return res.end(JSON.stringify({ entries: existing }));
      res.statusCode = 201; res.end(JSON.stringify({ id: "fb_1", createdAt: "2026-12-11T12:00:00Z" }));
    });
  });
  return new Promise((ok) => s.listen(0, () => ok({ s, calls, url: `http://127.0.0.1:${s.address().port}` })));
}

function env(url, extra = {}) {
  const f = join(mkdtempSync(join(tmpdir(), "fb-")), "r.md");
  writeFileSync(f, "title: My report\n\nSomething useful.\n");
  return { DELPHI_API_ACCESS_KEY: KEY, WALLET, DRY_RUN: "false", REPORT_FILE: f, FEEDBACK_URL: url, ...extra };
}

test("dry run sends nothing", async () => {
  const { s, calls, url } = await server([]);
  const out = []; assert.equal(await run(env(url, { DRY_RUN: "true" }), (l) => out.push(l)), "dry");
  assert.equal(calls.length, 0); assert.ok(!out.join("\n").includes(KEY)); s.close();
});

test("sends once with x-api-key (not Authorization) and never prints the key", async () => {
  const { s, calls, url } = await server([]);
  const out = []; assert.equal(await run(env(url), (l) => out.push(l)), "sent");
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.key, KEY); assert.equal(post.auth, undefined);
  assert.deepEqual(JSON.parse(post.body), { wallet: WALLET, area: "other", title: "My report", text: "Something useful." });
  assert.ok(!out.join("\n").includes(KEY)); s.close();
});

test("a second run does not send again", async () => {
  const { s, calls, url } = await server([{ id: "x", title: "My report" }]);
  assert.equal(await run(env(url), () => {}), "already");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0); s.close();
});
