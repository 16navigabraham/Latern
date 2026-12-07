// Picks markets, asks the model for ONE checkable fact, and fact-checks it in code before a human ever sees it.
import crypto from "node:crypto";
import { normalizeMarket } from "./diff.js";
import { htmlToText, quoteInText } from "./html.js";

export const MIN_HOURS_LEFT = 6;
export const MAX_PER_MARKET = 3;

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};

/** Which markets to research next: open, odds 20-80%, at least 6h before the cutoff, slots left, not scouted lately. */
export function selectCandidates(rawMarkets, state, now, { limit = 2, cooldownMs = 12 * 3600_000 } = {}) {
  const counts = state.counts ?? {};
  const scouted = state.scouted ?? {};
  return rawMarkets
    .map((m) => ({ norm: normalizeMarket(m, now), raw: m }))
    .filter(({ norm }) => {
      if (!norm.address || !norm.open) return false;
      if (typeof norm.yes !== "number" || norm.yes < 0.2 || norm.yes > 0.8) return false;
      if (norm.cutoffAt && Date.parse(norm.cutoffAt) - now < MIN_HOURS_LEFT * 3600_000) return false;
      if ((counts[norm.address] ?? 0) >= MAX_PER_MARKET) return false;
      if (scouted[norm.address] && now - scouted[norm.address] < cooldownMs) return false;
      return true;
    })
    .sort((a, b) => {
      const la = Date.parse(a.raw.listedAt ?? 0) || 0;
      const lb = Date.parse(b.raw.listedAt ?? 0) || 0;
      if (la !== lb) return lb - la; // newest listing first: early evidence earns most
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
Current YES probability: ${Math.round((m.yes ?? 0.5) * 100)}%.
Evidence cutoff: ${m.cutoffAt ?? "unknown"}.
Sources the forecaster ALREADY reads (do NOT use or repeat these): ${m.dataSources.length ? m.dataSources.join(", ") : "none listed"}.
${already}
WHAT PAYS: a fact only earns a reward if it MOVES the forecast. Generic background, definitions, how a data series works, or restating the question earn nothing. Prefer a fresh official reading compared directly with the threshold in the question (how far above or below it is, and what would have to change), a status change on a primary record, or a calculation on official data with the inputs shown.

TASK: Use web search to find ONE specific, dated, checkable fact that bears on how this question resolves and that is NOT widely reported. Good: a figure or status from a primary record (a regulator, statistics office, court docket, official gazette, company filing, release tracker), a calculation on official data, local or niche sources. Bad: widely reported news, a scheduled event everyone knows, opinion, other prediction markets or bookmaker odds, "nothing has changed".

RULES:
- The fact must be published on or before ${today}, from a page you actually retrieved.
- Give the EXACT sentence from the page that states the fact, copied word for word (30 to 300 characters). It will be checked against the page text.
- Never invent or guess a fact, date, number or URL. If you cannot find a new checkable fact, say so.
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
  if ((market.dataSources ?? []).some((s) => hostOf(s) === host)) return { ok: false, reason: "source_already_listed_for_market" };
  const existing = state.directions?.[market.address];
  if (draft.direction === "unclear") return { ok: false, reason: "direction_unclear" };
  if (existing && existing !== draft.direction) return { ok: false, reason: "would_submit_both_sides" };
  const hash = factHash(market.address, draft.fact);
  if ((state.factHashes ?? []).includes(hash)) return { ok: false, reason: "already_drafted" };
  let page;
  try {
    page = await fetchText(draft.source_url);
  } catch (e) {
    return { ok: false, reason: `cannot_fetch_source:${e.message}` };
  }
  const text = /<\s*(html|body|p|div)\b/i.test(page.text) ? htmlToText(page.text) : page.text;
  if (!quoteInText(draft.quote, text)) return { ok: false, reason: "quote_not_on_page" };
  return { ok: true, hash };
}
