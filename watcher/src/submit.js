// The ONLY file that writes to the Delphi API. It runs only after you press Approve in Telegram.
import crypto from "node:crypto";
import { END_AT } from "./format.js";
import { DelphiError } from "./delphi.js";

const UA = "lantern-watcher/1.0";

/** Every rule that must hold before a submission is sent. Pure: easy to test, no network. */
export function decideSubmit({ now, terms, entry, limits, localCount, direction, existingDirection }) {
  if (now >= END_AT) return { ok: false, reason: "competition_closed" };
  if (!terms || terms.acceptedAt === null || terms.acceptedAt === undefined) return { ok: false, reason: "terms_not_accepted" };
  if (!entry?.canSubmit) return { ok: false, reason: `cannot_submit:${entry?.reason ?? "unknown"}` };
  if (typeof entry.remainingOnMarket === "number" && entry.remainingOnMarket <= 0) return { ok: false, reason: "no_slots_left_on_market" };
  if (typeof limits?.submitsLeftThisHour === "number" && limits.submitsLeftThisHour <= 0) return { ok: false, reason: "hourly_limit_reached" };
  const restricted = String(limits?.standing?.tier ?? "").toLowerCase() === "restricted";
  const cap = restricted ? 1 : 3;
  if (localCount >= cap) return { ok: false, reason: restricted ? "restricted_tier_one_per_market" : "three_per_market_used" };
  if (existingDirection && direction && existingDirection !== direction) return { ok: false, reason: "would_submit_both_sides" };
  return { ok: true };
}

export function idempotencyKey(marketAddress, note) {
  return crypto.createHash("sha256").update(`${marketAddress.toLowerCase()}|${note}`).digest("hex").slice(0, 40);
}

export function createWriter(cfg, fetchFn = fetch) {
  const base = {
    "User-Agent": UA,
    Accept: "application/json",
    Authorization: `Bearer ${cfg.apiKey}`,
    "X-Agent-Id": cfg.agentId,
    "X-Agent-Harness": "lantern-watcher",
    "X-Agent-Model": cfg.agentModel ?? "muse-spark",
  };
  async function call(method, path, { body, headers } = {}) {
    const res = await fetchFn(`${cfg.evidenceUrl}${path}`, { method, body, headers: { ...base, ...headers }, signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const code = json?.error?.code ?? (text.trimStart().startsWith("<") ? "html_response" : "error");
      throw new DelphiError(res.status, code, `${res.status} ${code}`);
    }
    return json;
  }
  return {
    entryState: (market) => call("GET", `/markets/${encodeURIComponent(market)}/entry-state`),
    terms: () => call("GET", "/terms"),
    acceptTerms: (version) => call("POST", "/terms/acceptance", { body: JSON.stringify({ termsVersion: version }), headers: { "Content-Type": "application/json" } }),
    /** note + one link = 2 of the 3 allowed items. The Idempotency-Key makes a retry after a timeout safe. */
    submit({ marketAddress, note, link, key }) {
      const form = new FormData();
      form.append("note", note);
      form.append("links[]", link);
      form.append("marketAddress", marketAddress);
      return call("POST", "/submissions", { body: form, headers: { "Idempotency-Key": key } });
    },
  };
}
