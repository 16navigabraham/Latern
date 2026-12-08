import { test } from "node:test";
import assert from "node:assert/strict";
import { parseResponse } from "../src/meta.js";
import { selectCandidates, buildPrompt, extractJson, parseDraft, composeNote, verifyDraft, rateDraft, samePage, subjectTokens } from "../src/scout.js";
import { htmlToText, quoteInText } from "../src/html.js";
import { isPrivateIp, assertPublicUrl, safeFetchText } from "../src/safefetch.js";

const NOW = Date.parse("2026-12-07T10:00:00Z");
const mkt = (address, extra = {}) => ({ address, question: `Question ${address}?`, status: "open", odds: { yes: 0.5, no: 0.5 }, evidenceCutoffAt: "2026-12-10T10:00:00Z", dataSources: ["https://listed.example.org/feed"], listedAt: "2026-12-06T00:00:00Z", ...extra });

// the shape documented by Meta for the Responses API with web_search and include results
const META_REPLY = {
  output: [
    { id: "ws_1", type: "web_search_call", status: "completed", results: [{ type: "text_result", title: "Regulator register", url: "https://register.example.gov/entry/42", snippet: "Entry 42 updated 2026-12-05" }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: '{"found": false}', annotations: [{ type: "url_citation", url: "https://register.example.gov/entry/42", title: "Regulator register", start_index: 0, end_index: 5 }] }] },
  ],
};

test("meta: parses answer text, citations and raw search hits from a Responses API reply", () => {
  const p = parseResponse(META_REPLY);
  assert.equal(p.searched, true);
  assert.equal(p.text, '{"found": false}');
  assert.deepEqual(p.citations.map((c) => c.url), ["https://register.example.gov/entry/42"]);
  assert.equal(p.results[0].snippet, "Entry 42 updated 2026-12-05");
  assert.deepEqual(parseResponse({}).citations, []);
});

test("select: open, 20-80% odds, 2h+ before cutoff, slots left, not scouted lately; newest first", () => {
  const markets = [
    mkt("0xGOOD1", { listedAt: "2026-12-05T00:00:00Z" }),
    mkt("0xGOOD2", { listedAt: "2026-12-06T12:00:00Z" }),
    mkt("0xHIGH", { odds: { yes: 0.95, no: 0.05 } }),
    mkt("0xLOW", { odds: { yes: 0.1, no: 0.9 } }),
    mkt("0xCLOSING", { evidenceCutoffAt: "2026-12-07T11:00:00Z" }),
    mkt("0xCLOSED", { evidenceOpen: false }),
    mkt("0xFULL"),
    mkt("0xRECENT"),
  ];
  const state = { counts: { "0xfull": 3 }, scouted: { "0xrecent": NOW - 3600_000 } };
  const picks = selectCandidates(markets, state, NOW, { limit: 5 });
  assert.deepEqual(picks.map((p) => p.address), ["0xgood2", "0xgood1"]);
  assert.equal(picks[0].dataSources.length, 1);
});

test("prompt: tells the model what to avoid and requires an exact quote and JSON only", () => {
  const p = buildPrompt({ question: "Will X happen?", yes: 0.4, cutoffAt: "2026-12-10T00:00:00Z", dataSources: ["https://listed.example.org"] }, "2026-12-07");
  assert.match(p, /Will X happen\?/);
  assert.match(p, /ALREADY reads/);
  assert.match(p, /listed\.example\.org/);
  assert.match(p, /EXACT sentence/);
  assert.match(p, /ONLY one JSON object/);
  assert.match(p, /Never invent/);
});

test("prompt: states what pays, and lists facts we already sent so they are not repeated", () => {
  const m = { question: "Q?", yes: 0.5, cutoffAt: "2026-12-10T00:00:00Z", dataSources: [] };
  const fresh = buildPrompt(m, "2026-12-07");
  assert.match(fresh, /WHAT PAYS/);
  assert.match(fresh, /threshold in the question/);
  assert.doesNotMatch(fresh, /ALREADY SUBMITTED/);
  const again = buildPrompt(m, "2026-12-07", ["Entry 42 was updated on 5 December."]);
  assert.match(again, /ALREADY SUBMITTED THESE FACTS/);
  assert.match(again, /Entry 42 was updated on 5 December\./);
});

test("extractJson: finds the object inside prose and fences, copes with braces in strings, rejects junk", () => {
  assert.deepEqual(extractJson('Here:\n```json\n{"a": 1, "b": "x}y"}\n```'), { a: 1, b: "x}y" });
  assert.equal(extractJson("no json here"), null);
  assert.equal(extractJson('{"a": '), null);
});

const GOOD = { found: true, fact: "The register shows entry 42 was updated on 2026-12-05 to status active.", date: "2026-12-05", source_url: "https://register.example.gov/entry/42", publisher: "Example Regulator", quote: "Entry 42 status changed to active on 5 December 2026 by order of the board.", why: "Active status satisfies the resolution criteria.", direction: "yes" };

test("parseDraft: accepts a complete draft; rejects found:false, missing fields, bad dates", () => {
  assert.equal(parseDraft(JSON.stringify(GOOD)).ok, true);
  assert.equal(parseDraft(JSON.stringify(GOOD)).draft.direction, "yes");
  assert.equal(parseDraft('{"found": false}').reason, "model_found_nothing");
  assert.equal(parseDraft("blah").reason, "no_json");
  assert.equal(parseDraft(JSON.stringify({ ...GOOD, quote: "" })).reason, "missing_quote");
  assert.equal(parseDraft(JSON.stringify({ ...GOOD, date: "5 Dec" })).reason, "bad_date");
  assert.equal(parseDraft(JSON.stringify({ ...GOOD, direction: "maybe" })).draft.direction, "unclear");
});

test("composeNote: dated fact, source, the quote and why; capped in length", () => {
  const n = composeNote(parseDraft(JSON.stringify(GOOD)).draft);
  assert.match(n, /^As of 2026-12-05:/);
  assert.match(n, /Source: Example Regulator, https:\/\/register\.example\.gov\/entry\/42/);
  assert.match(n, /Quoted from the source:/);
  assert.ok(n.length < 3000);
});

const PAGE = "<html><body><h1>Register</h1><p>Entry 42 status changed to <b>active</b> on 5 December 2026 by order of the board.</p></body></html>";
const verifyArgs = (over = {}) => ({
  draft: parseDraft(JSON.stringify(GOOD)).draft,
  market: { address: "0xm", dataSources: ["https://listed.example.org/feed"] },
  citations: [{ url: GOOD.source_url }],
  results: [],
  today: "2026-12-07",
  state: {},
  fetchText: async () => ({ url: GOOD.source_url, text: PAGE }),
  ...over,
});

test("verify: passes when the model retrieved the page and the quote is really on it", async () => {
  assert.equal((await verifyDraft(verifyArgs())).ok, true);
});

test("verify: a made-up quote is thrown away", async () => {
  const draft = { ...verifyArgs().draft, quote: "Entry 42 was permanently revoked by the board on 6 December 2026." };
  assert.equal((await verifyDraft(verifyArgs({ draft }))).reason, "quote_not_on_page");
});

test("verify: a URL the model never retrieved is thrown away (even if the page exists)", async () => {
  assert.equal((await verifyDraft(verifyArgs({ citations: [], results: [{ url: "https://other.example/x" }] }))).reason, "source_not_retrieved_by_model");
});

test("verify: a source the forecaster already reads, a future date, an unclear direction, both sides, a repeat: all refused", async () => {
  const d = verifyArgs().draft;
  assert.equal((await verifyDraft(verifyArgs({ market: { address: "0xm", dataSources: ["https://www.register.example.gov/entry/42?lang=e#top"] } }))).reason, "source_already_listed_for_market");
  assert.equal((await verifyDraft(verifyArgs({ draft: { ...d, date: "2026-12-09" } }))).reason, "date_in_future");
  assert.equal((await verifyDraft(verifyArgs({ draft: { ...d, direction: "unclear" } }))).reason, "direction_unclear");
  assert.equal((await verifyDraft(verifyArgs({ state: { directions: { "0xm": "no" } } }))).reason, "would_submit_both_sides");
  const ok = await verifyDraft(verifyArgs());
  assert.equal((await verifyDraft(verifyArgs({ state: { factHashes: [ok.hash] } }))).reason, "already_drafted");
});

test("verify: a page that cannot be fetched is refused (the judge could not read it either)", async () => {
  const fetchText = async () => { throw new Error("http_403"); };
  assert.match((await verifyDraft(verifyArgs({ fetchText }))).reason, /cannot_fetch_source:http_403/);
});

test("html: text extraction and quote matching ignore tags, entities, case, curly quotes", () => {
  assert.equal(htmlToText("<p>A&nbsp;&amp;&nbsp;B <script>evil()</script>C</p>"), "A & B C");
  assert.equal(quoteInText("the board said it’s “active” now and forever more", "The Board said it's \"active\" now and forever more."), true);
  assert.equal(quoteInText("too short", "too short"), false);
});

test("safefetch: private, loopback, link-local and metadata addresses are refused", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
  const pub = async () => [{ address: "93.184.216.34" }];
  for (const bad of ["http://127.0.0.1/", "http://169.254.169.254/opc/v2/", "http://localhost/", "http://[::1]/", "file:///etc/passwd", "ftp://example.org/", "https://user:pw@example.org/", "https://example.org:8443/", "not a url"]) {
    await assert.rejects(assertPublicUrl(bad, pub), undefined, bad);
  }
  await assert.rejects(assertPublicUrl("https://sneaky.example/", async () => [{ address: "10.0.0.5" }]), /private_address/);
  await assert.doesNotReject(assertPublicUrl("https://example.org/page", pub));
});

test("safefetch: a redirect to an internal address is refused, and the body size is capped", async () => {
  const pub = async (h) => [{ address: h === "internal.example" ? "10.0.0.9" : "93.184.216.34" }];
  const redirecting = async () => new Response("", { status: 302, headers: { location: "https://internal.example/secret" } });
  await assert.rejects(safeFetchText("https://example.org/a", { fetchFn: redirecting, lookup: pub }), /private_address/);
  const big = async () => new Response("x".repeat(1_600_000), { status: 200, headers: { "content-type": "text/html" } });
  await assert.rejects(safeFetchText("https://example.org/a", { fetchFn: big, lookup: pub }), /too_large/);
  const ok = async () => new Response("<p>hello</p>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  assert.equal((await safeFetchText("https://example.org/a", { fetchFn: ok, lookup: pub })).text, "<p>hello</p>");
  const binary = async () => new Response("zzz", { status: 200, headers: { "content-type": "application/pdf" } });
  await assert.rejects(safeFetchText("https://example.org/a", { fetchFn: binary, lookup: pub }), /not_text/);
});

test("rateDraft: a fresh, numeric, on-threshold, official draft is suggested for approval", () => {
  const r = rateDraft({ note: "As of 2026-12-06: NESO forecasts INDO of 41,900 MW for the period.\nWhy it matters for this market: that is 600 MW under the 42,500 MW threshold.", fact: "NESO forecasts INDO of 41,900 MW", link: "https://www.neso.energy/data", question: "Will INDO be below 42,500 MW?" }, "2026-12-07");
  assert.equal(r.good, r.total);
  assert.match(r.verdict, /worth approving/);
  assert.ok(r.checks.some((c) => /Official-looking/.test(c.text)));
});

test("rateDraft: an old, number-free, off-topic, unofficial draft is suggested for skipping", () => {
  const r = rateDraft({ note: "As of 2026-11-01: Demand is generally high in winter.", fact: "Demand is generally high in winter", link: "https://some-blog.example.com/post", question: "Will INDO be below 42,500 MW?" }, "2026-12-07");
  assert.match(r.verdict, /skip/);
  assert.ok(r.checks.some((c) => /Old:/.test(c.text)));
  assert.ok(r.checks.some((c) => /No specific number/.test(c.text)));
  assert.ok(r.checks.some((c) => /Never mentions the number in the question/.test(c.text)));
});

test("rateDraft: dates do not count as numbers; a question without a number skips the threshold check", () => {
  const r = rateDraft({ note: "As of 2026-12-06: the court docket shows a hearing was set for 12 December 2026.", fact: "hearing set for 2026-12-12", link: "https://blog.example.com/x", question: "Will the court rule by Dec 31?" }, "2026-12-07");
  assert.ok(!r.checks.some((c) => /number in the question/.test(c.text)), "no threshold line when the question has no number");
  assert.ok(r.checks.some((c) => /No specific number besides dates/.test(c.text)));
  assert.match(r.verdict, /skip/);
  const border = rateDraft({ note: "As of 2026-12-06: the register lists 1,250 active licences.", fact: "1,250 active licences", link: "https://register.example.gov/licences", question: "Will it list over 1,200 licences?" }, "2026-12-07");
  assert.equal(border.good, border.total - 1);
  assert.match(border.verdict, /Borderline/);
});

test("a newer page from the same publisher as a listed source is allowed (only the exact listed page is priced in)", async () => {
  const market = { address: "0xm", dataSources: ["https://register.example.gov/"] };
  assert.equal((await verifyDraft(verifyArgs({ market }))).ok, true);
  assert.equal(samePage("https://a.example/x/", "https://www.a.example/x?y=1"), true);
  assert.equal(samePage("https://a.example/x", "https://a.example/y"), false);
});

test("the market's resolution criteria reach the model verbatim, and the model must say which part the fact bears on", () => {
  const p = buildPrompt({ question: "Will Z win?", criteria: "Resolution criteria:\n- \"Yes\": Wins if Elections Canada confirms Z was declared elected.", yes: 0.4, cutoffAt: "x", dataSources: [] }, "2026-12-07");
  assert.match(p, /RESOLUTION CRITERIA/);
  assert.match(p, /Elections Canada confirms Z was declared elected/);
  assert.match(p, /which part of the resolution criteria/);
});

test("select: skips an empty judgement pot and prefers the market with more pot left", () => {
  const m = (a, j) => mkt(a, { resolutionCriteria: "c", potsRemaining: { judgement: String(j), settlement: "30000000" } });
  const picks = selectCandidates([m("0xsmall", 2_000_000), m("0xbig", 17_000_000), m("0xempty", 200_000)], {}, NOW, { limit: 5 });
  assert.deepEqual(picks.map((p) => p.address), ["0xbig", "0xsmall"]);
  assert.equal(picks[0].criteria, "c");
  assert.match(picks[0].pots, /judgement 17 USDC, settlement 30 USDC/);
});

test("verify: a PDF or bot-blocking page the VM cannot read passes only if the quote is in what Meta's search retrieved, and is marked weak", async () => {
  const fetchText = async () => { throw new Error("not_text"); };
  const inSnippet = [{ url: GOOD.source_url, title: "x", snippet: "…Entry 42 status changed to active on 5 December 2026 by order of the board. See annex…" }];
  const v = await verifyDraft(verifyArgs({ fetchText, results: inSnippet }));
  assert.equal(v.ok, true);
  assert.equal(v.weak, true);
  const notThere = [{ url: GOOD.source_url, title: "x", snippet: "an unrelated snippet about something else entirely, nothing to do with entry forty-two" }];
  assert.match((await verifyDraft(verifyArgs({ fetchText, results: notThere }))).reason, /cannot_fetch_source:not_text/);
  const otherPage = [{ url: "https://other.example/page", title: "x", snippet: GOOD.quote }];
  assert.match((await verifyDraft(verifyArgs({ fetchText, results: otherPage }))).reason, /cannot_fetch_source/);
  const dns = async () => { throw new Error("private_address"); };
  assert.match((await verifyDraft(verifyArgs({ fetchText: dns, results: inSnippet }))).reason, /cannot_fetch_source:private_address/, "an internal address is never rescued by a snippet");
});

test("rateDraft: a weak (unverified by the server) draft is told to be opened by hand", () => {
  const r = rateDraft({ note: "As of 2026-12-06: the court docket lists case T-57/2 for 1,250 EUR.", fact: "x", link: "https://curia.europa.eu/doc.pdf", question: "Will the court dismiss case T-57/2?", weak: true }, "2026-12-07");
  assert.ok(r.checks[0].text.includes("OPEN THE LINK YOURSELF"));
  assert.equal(r.checks[0].ok, false);
});

test("select: skips configured categories (sports by default in the service)", () => {
  const picks = selectCandidates([mkt("0xsport", { category: "sports" }), mkt("0xvote", { category: "votes_government" })], {}, NOW, { limit: 5, skipCategories: ["sport"] });
  assert.deepEqual(picks.map((p) => p.address), ["0xvote"]);
  assert.equal(selectCandidates([mkt("0xsport", { category: "sports" })], {}, NOW, { limit: 5 }).length, 1, "no skip list means no filtering");
});

test("rateDraft: the Brighton draft (general budget news for a specific Cabinet decision) is now suggested for skipping", () => {
  const note = `As of 2026-12-02: On 2 December 2026 Brighton & Hove City Council said its draft budget forecasts a \u00a3342 million Net General Fund budget with \u00a318.4 million savings.
Source: Brighton & Hove City Council, https://www.brighton-hove.gov.uk/news/2026/council-publishes-draft-202728-budget
Quoted from the source: "The draft budget forecasts a Net General Fund budget of \u00a3342 million, with proposed savings of \u00a318.4 million in 2027/8, increasing to total \u00a352 million by 2030/31."
Why it matters for this market: a council committing to savings is less likely to approve the extra money.`;
  const r = rateDraft({ note, fact: "On 2 December 2026 Brighton & Hove City Council said its draft budget forecasts a \u00a3342 million budget", link: "https://www.brighton-hove.gov.uk/news/2026/council-publishes-draft-202728-budget", question: "Will Brighton & Hove City Council's Cabinet decide on Dec 10, 2026 to proceed with building the Withdean pool by approving extra capital?" }, "2026-12-07");
  assert.ok(r.checks.some((c) => !c.ok && /never mentions what the market is about/.test(c.text)));
  assert.match(r.verdict, /skip/);
});

test("rateDraft: a quote that names the market's subject passes that check", () => {
  const note = 'As of 2026-12-06: x 41,900.\nQuoted from the source: "The Cabinet report recommends approving the additional capital for the Withdean pool."\nWhy it matters: y';
  const r = rateDraft({ note, fact: "The Cabinet report recommends approval", link: "https://democracy.brighton-hove.gov.uk/doc", question: "Will Brighton & Hove City Council's Cabinet approve extra capital for the Withdean pool?" }, "2026-12-07");
  assert.ok(r.checks.some((c) => c.ok && /itself mentions the market's subject/.test(c.text)));
});

test("subjectTokens: named things only, not the first word, months or filler", () => {
  assert.deepEqual(subjectTokens("Will Pierre C\u00e9r\u00e9 (NDP) win the Dec 7, 2026 by-election in Rosemont\u2013La Petite-Patrie, per Elections Canada?"), ["Pierre", "C\u00e9r\u00e9", "NDP", "Rosemont", "Petite-Patrie", "Elections", "Canada"]);
  assert.ok(!subjectTokens("Will it rain in Dec?").includes("Dec"));
});

test("select: sports are skipped by the readable label as well as the machine name", () => {
  const picks = selectCandidates([mkt("0xa", { category: "football_leagues", categoryLabel: "Sports" }), mkt("0xb", { category: "votes_government", categoryLabel: "Votes and government" })], {}, NOW, { limit: 5, skipCategories: ["sport"] });
  assert.deepEqual(picks.map((p) => p.address), ["0xb"]);
});

test("prompt: public standings, tables, scores and prices are named as already priced in", () => {
  const p = buildPrompt({ question: "Q?", yes: 0.5, cutoffAt: "x", dataSources: [] }, "2026-12-07");
  assert.match(p, /standing, league table, score, ranking, price, poll average/);
});

test("prompt: pushes the model towards local-language, regional and primary sources the forecaster is unlikely to read", () => {
  const p = buildPrompt({ question: "Q?", yes: 0.5, cutoffAt: "x", dataSources: [] }, "2026-12-07");
  assert.match(p, /local language of the place or body the question is about/);
  assert.match(p, /regional or primary sources/);
  assert.match(p, /without a login/);
});

test("rateDraft: a hypothetical calculation on public rules is flagged", () => {
  const r = rateDraft({ note: "As of 2026-12-06: if the Turner hammered at £50 million the premium adds £8.01 million.\nQuoted from the source: \"If the Turner hypothetically hammered at £50 million, the premium is £8.01 million\"\n", fact: "premium on a hypothetical hammer", link: "https://example.com/guide", question: "Will Turner sell for £55M or more?" }, "2026-12-07");
  assert.ok(r.checks.some((c) => !c.ok && /hypothetical/.test(c.text)));
  assert.match(r.verdict, /skip/);
});

test("buildPrompt: blogs, guides and hypothetical calculations are not accepted sources", () => {
  const p = buildPrompt({ question: "Q?", yes: 0.5, cutoffAt: "x", dataSources: [] }, "2026-12-07");
  assert.match(p, /NOT ACCEPTED AS A SOURCE/);
});

test("selectCandidates: chess and esports matches are skipped", () => {
  const now = Date.parse("2026-12-07T09:00:00Z");
  const mk = (q) => ({ address: "0x1", question: q, category: "niche", categoryLabel: "Niche", status: "open", evidenceOpen: true, odds: { yes: 0.5 }, closesAt: "2026-12-10T00:00:00Z", evidenceCutoffAt: "2026-12-09T00:00:00Z", potsRemaining: { judgement: "5000000", settlement: "0" } });
  assert.equal(selectCandidates([mk("Will Wesley So beat X in their Speed Chess Championship match?")], {}, now).length, 0);
  assert.equal(selectCandidates([mk("Will the council approve the plan?")], {}, now).length, 1);
});

test("rateDraft: a clock time or season in the question is not treated as the threshold", () => {
  const q = "Will USDA publish by Dec 10, 2026 20:30 UTC a report showing 2026/27 US corn net sales above 1,450,000 MT?";
  const r = rateDraft({ note: "As of 2026-12-04: sales totaled 1.325 million metric tons for the prior week.\nQuoted from the source: \"sales totaled 1.325 million\"\n", fact: "sales totaled 1.325 million", link: "https://www.usda.gov/x", question: q }, "2026-12-07");
  const c = r.checks.find((x) => /number in the question/.test(x.text));
  assert.equal(c.ok, false);
  assert.match(c.text, /1450000/);
});

test("rateDraft: 11.0 in the question matches 11 ft in the note", () => {
  const r = rateDraft({ note: "As of 2026-12-07: the NWS forecast for VCKM6 is 15.6 ft, which is 4.6 ft above the 11 ft threshold.\nQuoted from the source: \"NWS NWPS forecast, gauge VCKM6: 15.6 ft\"\n", fact: "forecast 15.6 ft, 4.6 ft above the 11 ft threshold", link: "https://api.water.noaa.gov/x", question: "Will the Mississippi River at Vicksburg (NWS gauge VCKM6) be at or above 11.0 ft at 12:00 UTC on Dec 9, 2026?", quote: "NWS NWPS forecast, gauge VCKM6: 15.6 ft" }, "2026-12-07");
  assert.ok(r.checks.find((c) => /number in the question/.test(c.text)).ok);
});
