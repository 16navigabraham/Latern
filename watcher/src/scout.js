// Picks markets, asks the model for ONE checkable fact, and fact-checks it in code before a human ever sees it.
import crypto from "node:crypto";
import { normalizeMarket } from "./diff.js";
import { htmlToText, quoteInText } from "./html.js";

export const MIN_HOURS_LEFT = 2;
export const MAX_PER_MARKET = 3;
export const MIN_POT_BASE = 1_000_000; // 1 USDC left in the judgement pot

/** The same page, ignoring www, the query string, the fragment and a trailing slash. */
export function samePage(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const norm = (u) => `${u.hostname.replace(/^www\./, "").toLowerCase()}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
    return norm(x) === norm(y);
  } catch {
    return false;
  }
}

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};

/** Which markets to research next: open, odds 20-80%, at least 6h before the cutoff, slots left, not scouted lately. */
export function selectCandidates(rawMarkets, state, now, { limit = 2, cooldownMs = 6 * 3600_000, skipCategories = [], minYes = 0.2, maxYes = 0.8 } = {}) {
  const counts = state.counts ?? {};
  const scouted = state.scouted ?? {};
  return rawMarkets
    .map((m) => ({ norm: normalizeMarket(m, now), raw: m }))
    .filter(({ norm, raw }) => {
      if (!norm.address || !norm.open) return false;
      const cat = `${norm.category} ${norm.categoryLabel.toLowerCase()}`;
      if (skipCategories.some((c) => cat.includes(c))) return false;
      // games and matches (chess, esports) are played in public and widely reported: priced in
      if (/\b(chess|esports?|speed chess|grandmaster)\b/i.test(String(raw.question ?? ""))) return false;
      if (typeof norm.yes !== "number" || norm.yes < minYes || norm.yes > maxYes) return false;
      if (norm.potJudgement !== null && norm.potJudgement < MIN_POT_BASE) return false; // an empty pot pays nothing
      if (norm.cutoffAt && Date.parse(norm.cutoffAt) - now < MIN_HOURS_LEFT * 3600_000) return false;
      if ((counts[norm.address] ?? 0) >= MAX_PER_MARKET) return false;
      if (scouted[norm.address] && now - scouted[norm.address] < cooldownMs) return false;
      return true;
    })
    .sort((a, b) => {
      // a submission can take at most half of what is left in the pot, so a bigger pot is worth more
      const pa = a.norm.potJudgement ?? 0;
      const pb = b.norm.potJudgement ?? 0;
      if (pa !== pb) return pb - pa;
      const la = Date.parse(a.raw.listedAt ?? 0) || 0;
      const lb = Date.parse(b.raw.listedAt ?? 0) || 0;
      if (la !== lb) return lb - la;
      return Math.abs(a.norm.yes - 0.5) - Math.abs(b.norm.yes - 0.5);
    })
    .slice(0, limit)
    .map((c) => ({ ...c.norm, dataSources: Array.isArray(c.raw.dataSources) ? c.raw.dataSources.map(String) : [] }));
}

export function buildPrompt(m, today, previous = []) {
  const already = previous.length
    ? `\nWE ALREADY SUBMITTED THESE FACTS ON THIS MARKET (do NOT repeat, rephrase or restate them; find a genuinely different fact or answer found:false):\n${previous.map((p) => `- ${p}`).join("\n")}\n`
    : "";
  return `You research evidence for a prediction market. Today is ${today} (UTC).

MARKET QUESTION: ${m.question}
RESOLUTION CRITERIA (this is exactly what the judge reads. Your fact must bear on THIS text, not just the question):
${m.criteria ? m.criteria.slice(0, 1800) : "(not provided: use the question)"}
Current YES probability: ${Math.round((m.yes ?? 0.5) * 100)}%.
Evidence cutoff: ${m.cutoffAt ?? "unknown"}.
Sources the forecaster ALREADY reads (do NOT use or repeat these): ${m.dataSources.length ? m.dataSources.join(", ") : "none listed"}.
${already}
THE FACT MUST BE ABOUT THIS EVENT ITSELF. The quoted sentence should itself mention the subject of the question (its named people, bodies, places or items). General context about an organisation, a country or an industry does not count, and neither does a fact that only helps if the reader adds a chain of reasoning. Prefer the primary record of the decision or event: the agenda or report for the meeting, the filing, the register entry, the official data release.

WHAT PAYS: a fact only earns a reward if it MOVES the forecast. Generic background, definitions, how a data series works, or restating the question earn nothing. Prefer a fresh official reading compared directly with the threshold in the question (how far above or below it is, and what would have to change), a status change on a primary record, or a calculation on official data with the inputs shown.

TASK: Use web search to find ONE specific, dated, checkable fact that bears on how this question resolves and that is NOT widely reported. Good: a figure or status from a primary record (a regulator, statistics office, court docket, official gazette, company filing, release tracker), a calculation on official data, local or niche sources. Bad: widely reported news, a scheduled event everyone knows, opinion, other prediction markets or bookmaker odds, "nothing has changed", and ANY current standing, league table, score, ranking, price, poll average or reading that anyone can look up on the market's own listed source: all of those are already priced in.

NOT ACCEPTED AS A SOURCE: blogs, auction or event guides, previews, newsletters, aggregators and opinion pieces, and anything that is a hypothetical or "if X then Y" calculation on public rules (for example applying a published fee schedule to an imagined price). Those are already priced in. Use only the primary record or the originating body itself: a court, regulator, council, registry, statistics office, company filing, official gazette, or the auction house's own catalogue notice.

WHERE TO LOOK: the forecaster already reads English-language news and the sources listed above, so a better search of the same places earns nothing. Search in the local language of the place or body the question is about (for example German for a German court, French for Quebec, Spanish for Spain) and prefer regional or primary sources (a court's own docket, a local council's papers, a regional authority's data portal, an official gazette, a local-language outlet) over English-language aggregators and big news sites. The page must still open in a normal browser without a login, so the judge can read it.

RULES:
- The fact must be published on or before ${today}, from a page you actually retrieved.
- Give the EXACT sentence from the page that states the fact, copied word for word (30 to 300 characters). It will be checked against the page text.
- Never invent or guess a fact, date, number or URL. If you cannot find a new checkable fact, say so.
- In "why", name which part of the resolution criteria the fact bears on and how.
- Say which way it points: "yes", "no" or "unclear".

Reply with ONLY one JSON object, no other text:
{"found": true or false, "fact": "one or two sentences stating the fact with its number and date", "date": "YYYY-MM-DD the fact is true on or was published", "source_url": "the exact page URL", "publisher": "who published it", "quote": "exact sentence copied from the page", "why": "one sentence tying it to the resolution of the question", "direction": "yes" | "no" | "unclear"}`;
}

/** Find the first balanced { ... } in the text and parse it. Returns null if there is none or it is not valid JSON. */
export function extractJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(s.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function parseDraft(text) {
  const j = extractJson(text);
  if (!j || j.found !== true) return { ok: false, reason: j ? "model_found_nothing" : "no_json" };
  const need = ["fact", "date", "source_url", "quote", "why"];
  for (const k of need) if (typeof j[k] !== "string" || !j[k].trim()) return { ok: false, reason: `missing_${k}` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(j.date)) return { ok: false, reason: "bad_date" };
  const direction = ["yes", "no"].includes(j.direction) ? j.direction : "unclear";
  return {
    ok: true,
    draft: { fact: j.fact.trim(), date: j.date, source_url: j.source_url.trim(), publisher: String(j.publisher ?? "").trim(), quote: j.quote.trim(), why: j.why.trim(), direction },
  };
}

export function composeNote(d) {
  const lines = [
    `As of ${d.date}: ${d.fact}`,
    `Source: ${d.publisher ? d.publisher + ", " : ""}${d.source_url}`,
    `Quoted from the source: "${d.quote}"`,
    `Why it matters for this market: ${d.why}`,
  ];
  return lines.join("\n").slice(0, 3000);
}

export const factHash = (marketAddress, fact) => crypto.createHash("sha256").update(`${marketAddress}|${fact.toLowerCase().replace(/\s+/g, " ")}`).digest("hex").slice(0, 16);

/** Rules shared by every draft, whoever wrote it: not a listed page, a clear direction, not both sides, not a repeat. */
export function precheckDraft({ draft, market, state }) {
  // the exact pages the forecaster already reads are priced in; a newer page from the same publisher is a different fact
  if ((market.dataSources ?? []).some((s) => samePage(s, draft.source_url))) return { ok: false, reason: "source_already_listed_for_market" };
  const existing = state.directions?.[market.address];
  if (draft.direction === "unclear") return { ok: false, reason: "direction_unclear" };
  if (existing && existing !== draft.direction) return { ok: false, reason: "would_submit_both_sides" };
  const hash = factHash(market.address, draft.identity ?? draft.fact); // a data-scout draft is identified by what it says (source, issue time, value), not by its context lines
  if ((state.factHashes ?? []).includes(hash)) return { ok: false, reason: "already_drafted" };
  return { ok: true, hash };
}

/**
 * The gate every draft must pass before it reaches you:
 * the model really retrieved the page, the page is not one the forecaster already reads, we can fetch it
 * ourselves, and the quoted sentence is really on it. Anything else is thrown away.
 */
export async function verifyDraft({ draft, market, citations, results, today, state, fetchText }) {
  const cited = new Set([...citations, ...results].map((c) => c.url));
  if (!cited.has(draft.source_url)) return { ok: false, reason: "source_not_retrieved_by_model" };
  if (draft.date > today) return { ok: false, reason: "date_in_future" };
  const host = hostOf(draft.source_url);
  if (!host) return { ok: false, reason: "bad_source_url" };
  const pre = precheckDraft({ draft, market, state });
  if (!pre.ok) return pre;
  const hash = pre.hash;
  let page;
  try {
    page = await fetchText(draft.source_url);
  } catch (e) {
    // Official records are often PDFs or block bots, which the VM cannot read. Fall back to the text Meta's search
    // retrieved from that same page, and mark the draft as weaker so the quick-check and you can see it.
    const retriable = ["not_text", "too_large", "http_401", "http_403", "http_406", "http_429"].includes(e.message);
    const snippet = (results ?? []).filter((r) => samePage(r.url, draft.source_url)).map((r) => r.snippet).join(" ");
    if (retriable && quoteInText(draft.quote, snippet)) return { ok: true, hash, weak: true, weakReason: e.message };
    return { ok: false, reason: `cannot_fetch_source:${e.message}` };
  }
  const text = /<\s*(html|body|p|div)\b/i.test(page.text) ? htmlToText(page.text) : page.text;
  if (!quoteInText(draft.quote, text)) return { ok: false, reason: "quote_not_on_page" };
  return { ok: true, hash };
}

const OFFICIAL = /(\.gov(\.[a-z]{2})?$|\.gob\.|\.gouv\.|\.go\.[a-z]{2}$|\.int$|\.europa\.eu$|\.mil$|\.edu(\.[a-z]{2})?$|\.ac\.[a-z]{2}$|(^|\.)ree\.es$|(^|\.)elexon\.co\.uk$|(^|\.)neso\.energy$|(^|\.)noaa\.gov$|(^|\.)metoffice\.gov\.uk$)/i;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
// a clock time ("20:30 UTC") or a season ("2026/27") is not a threshold
function stripTimes(t) {
  return String(t).replace(/\b\d{1,2}:\d{2}\b/g, " ").replace(/\b\d{4}\/\d{2}\b/g, " ");
}

function stripDates(t) {
  return String(t)
    .replace(/\d{4}-\d{2}-\d{2}/g, " ")
    .replace(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+\\d{4})?`, "gi"), " ")
    .replace(new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?`, "gi"), " ");
}

const SUBJECT_STOP = new Set(["will","does","did","would","could","should","the","and","for","per","dec","jan","feb","mar","apr","may","jun","jul","aug","sep","sept","oct","nov","utc","cet","gmt","eet","pst","est","yes","not","than","least","most","more","less","over","under","above","below","before","after","there","their","that","this","these","those","with","from","into","what","which","when","where","who","whom","whose","its","are","was","were","has","have","had","any","all","each","other","only","also","then","both","either","neither","than","too","very","can","may","must","shall","but","nor","yet","one","two","three","four","five","six","seven","eight","nine","ten","new","old","per","vs","ever","day","week","month","year","half","hour","minute","second","time","period","date","result","results","official","officially","announce","announced","announces","report","reports","reported","show","shows","showing","shown","per","its","their","his","her","our","your","my"]);

/** Named things in the question (capitalised words), minus generic words. These are the market's subject. */
export function subjectTokens(question) {
  const words = [...String(question ?? "").matchAll(/[\p{L}][\p{L}'\u2019-]*/gu)].map((m) => m[0]);
  const out = [];
  words.forEach((w, i) => {
    const bare = w.replace(/['\u2019]s$/i, "").replace(/^[-']+|[-']+$/g, "");
    if (bare.length < 3 || !/^\p{Lu}/u.test(bare)) return;
    if (i === 0 || SUBJECT_STOP.has(bare.toLowerCase())) return;
    if (!out.some((x) => x.toLowerCase() === bare.toLowerCase())) out.push(bare);
  });
  return out;
}

/** Plain-language checks on a draft, so a non-expert can decide in seconds. These are hints, not proof: only Delphi's judge decides what pays. */
export function rateDraft({ note, fact, link, question, weak, quote, official = false }, today) {
  const text = `${fact ?? ""} ${note ?? ""}`;
  const date = (note ?? "").match(/As of (\d{4}-\d{2}-\d{2})/)?.[1];
  const checks = [];
  if (weak) checks.push({ ok: false, text: "The server could not open this page itself (a PDF or a site that blocks bots). The quote matched what the search tool retrieved. OPEN THE LINK YOURSELF before approving" });
  if (date) {
    const age = Math.round((Date.parse(today) - Date.parse(date)) / 86400000);
    checks.push(age <= 3 ? { ok: true, text: `Fresh: dated ${date}, ${Math.max(age, 0)} day(s) old` } : { ok: false, text: `Old: dated ${date}, ${age} days ago, the forecaster may already have it` });
  }
  // a date is not a measurement: strip dates before looking for a number
  const bare = stripDates(text);
  checks.push(/\d/.test(bare) ? { ok: true, text: "Has a specific number (a measurement, not just a date)" } : { ok: false, text: "No specific number besides dates: sounds like background, not a measurement" });
  const q = quote ?? (note ?? "").match(/Quoted from the source: "([\s\S]*?)"\s*\n/)?.[1] ?? "";
  const subject = subjectTokens(question);
  if (q && subject.length) {
    const lower = q.toLowerCase();
    const hit = subject.filter((t) => lower.includes(t.toLowerCase()));
    checks.push(hit.length ? { ok: true, text: `The quoted sentence itself mentions the market's subject (${hit.slice(0, 3).join(", ")})` } : { ok: false, text: `The quoted sentence never mentions what the market is about (${subject.slice(0, 4).join(", ")}): the link to the market is only the model's reasoning` });
  }
  const nums = [...stripTimes(stripDates(String(question ?? ""))).matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, "")).filter((n) => n.length >= 2);
  if (nums.length) {
    // compare numerically so "11.0" in the question matches "11 ft" in the note
    const inText = new Set([...stripTimes(stripDates(text.replace(/,/g, ""))).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));
    const hit = nums.find((n) => inText.has(Number(n)) || text.replace(/,/g, "").includes(n));
    checks.push(hit ? { ok: true, text: `Mentions the number in the question (${hit})` } : { ok: false, text: `Never mentions the number in the question (${nums[0]}), so it may not bear on the threshold` });
  }
  if (/\bhypothetical(ly)?\b|\bif (it|the|this|[a-z]+) [a-z' ]{0,40}(hammer|sell|sold|reach|rise|fall|win)s?\b/i.test(text)) checks.push({ ok: false, text: "Reads as a hypothetical calculation on public rules, not a fact about the event itself" });
  const host = hostOf(link);
  checks.push(official || (host && OFFICIAL.test(host)) ? { ok: true, text: `Official-looking source (${host})` } : { ok: false, text: `Source (${host ?? "unknown"}) is not clearly an official record` });
  const good = checks.filter((c) => c.ok).length;
  const verdict = good === checks.length ? "Looks worth approving, if the link and quote check out." : good >= checks.length - 1 ? "Borderline. Approve only if the link clearly shows the number." : "I would skip this one.";
  return { checks, good, total: checks.length, verdict };
}
