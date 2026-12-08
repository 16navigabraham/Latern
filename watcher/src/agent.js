// The scout's workflow: research a market, fact-check the draft, show it to you in Telegram, and submit ONLY if you press Approve.
import crypto from "node:crypto";
import { END_AT, lagos, untilText } from "./format.js";
import { selectCandidates, buildPrompt, parseDraft, composeNote, verifyDraft, precheckDraft, rateDraft } from "./scout.js";
import { matchDataSource, runDataSource, fetchOfficialJson, fetchOfficialText } from "./datascout.js";
import { decideSubmit, idempotencyKey } from "./submit.js";

const DRAFT_TTL_MS = 12 * 3600_000;
const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));

// One short line for an automatic run. Null when nothing was researched (outside hours, paused, nothing to do), so quiet hours stay quiet.
export function summarizeScout(report) {
  const text = String(report ?? "");
  if (/^(Scout is off|The competition is closed|Paused|Outside scouting|\d+ drafts? (is|are) waiting|Daily research cap|Could not read|No market qualifies|A research run)/.test(text)) return null;
  const lines = text.split("\n").filter((l) => l.includes(": ") && !/already (submitted on this market|waiting)/.test(l)); // skips that looked at nothing are not research
  if (!lines.length) return null;
  const drafts = lines.filter((l) => /draft sent to you/.test(l)).length;
  return `Scout ran: ${lines.length} market(s) looked at, ${drafts} draft(s) sent to you, ${lines.length - drafts} dropped or rejected.`;
}

export function createAgent({ cfg, store, delphi, meta, writer, tg, fetchText, fetchJson = fetchOfficialJson, fetchRaw = fetchOfficialText, dataScout = true, now = () => Date.now(), log = console.log }) {
  const st = () => store.state;
  const save = () => store.save();
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const pending = () => Object.values(st().drafts ?? {}).filter((d) => d.status === "pending");

  function inScoutHours() {
    const h = new Date(now()).getUTCHours();
    return h >= cfg.scoutFromUtc && h < cfg.scoutToUtc;
  }

  function expireDrafts() {
    for (const d of Object.values(st().drafts ?? {})) {
      if (d.status === "pending" && now() - d.createdAt > DRAFT_TTL_MS) d.status = "expired";
      // a crash mid-approval must not strand a draft: put it back after 10 minutes (the Idempotency-Key makes a resend safe)
      if (d.status === "approving" && now() - (d.approvingAt ?? 0) > 10 * 60_000) d.status = "pending";
    }
    const ids = Object.keys(st().drafts ?? {});
    if (ids.length > 60) for (const id of ids.slice(0, ids.length - 60)) delete st().drafts[id];
  }

  let scouting = false;

  /** Research up to 2 markets. Returns a short report string. Only one run at a time. */
  async function scoutOnce(opts = {}) {
    if (scouting) return "A research run is already in progress. I will message you when it finishes.";
    scouting = true;
    try {
      return await scoutRun(opts);
    } finally {
      scouting = false;
    }
  }

  async function scoutRun({ force = false } = {}) {
    if (!meta && !dataScout) return "Scout is off: no META_API_KEY is set.";
    if (now() >= END_AT) return "The competition is closed.";
    if (st().paused && !force) return "Paused.";
    if (!force && !inScoutHours()) return "Outside scouting hours.";
    expireDrafts();
    if (pending().length >= cfg.maxPending) return `${pending().length} drafts are waiting for you. Approve or skip them first.`;
    const day = today();
    st().metaCalls = st().metaCalls ?? {};
    const capped = (st().metaCalls[day] ?? 0) >= cfg.metaMaxPerDay;
    if (capped && !dataScout) return `Daily research cap (${cfg.metaMaxPerDay}) reached.`;

    let markets;
    try {
      markets = await delphi.markets();
    } catch (e) {
      return `Could not read the market list (${e.message}).`;
    }
    const room = cfg.maxPending - pending().length;
    // data-scout markets may sit outside 20-80% (the code decides the direction from the numbers); Meta research keeps 20-80%
    const wide = selectCandidates(markets, st(), now(), { limit: 100, minYes: 0.05, maxYes: 0.95, cooldownMs: 3600_000, skipCategories: cfg.scoutSkipCategories ?? [] }); // data scout is free: re-check hourly; model research below keeps its 6 h wait
    const dataPicks = dataScout ? wide.map((m) => ({ m, matched: matchDataSource(m) })).filter((x) => x.matched).slice(0, room) : [];
    const metaPicks = meta && !capped ? wide.filter((m) => !matchDataSource(m) && m.yes >= 0.2 && m.yes <= 0.8 && !(st().scouted?.[m.address] && now() - st().scouted[m.address] < 6 * 3600_000)).slice(0, Math.min(2, room)) : [];
    if (!dataPicks.length && !metaPicks.length) return capped ? `Daily research cap (${cfg.metaMaxPerDay}) reached.` : "No market qualifies right now (open, 20-80% odds, 2h+ before cutoff, slots left).";

    const report = [];
    let made = 0;
    // data scout first: our code fetches the official data, so no model call and no daily-cap use
    for (const { m, matched } of dataPicks) {
      if (made >= room) break;
      if (Object.values(st().drafts ?? {}).some((d) => d.market === m.address && (d.status === "pending" || d.status === "approving"))) {
        report.push(`${clip(m.question, 60)}: data scout: a draft is already waiting`);
        continue;
      }
      // a second data note on a market that already has a submission adds nothing the first did not say
      if ((st().counts?.[m.address] ?? 0) > 0) {
        report.push(`${clip(m.question, 60)}: data scout: already submitted on this market`);
        continue;
      }
      log(`datascout: ${matched.source.id} for ${m.address} "${clip(m.question, 80)}"`);
      const res = await runDataSource(matched, { fetchJson, fetchText: fetchRaw, now: now() });
      if (res.skip) {
        log(`datascout: ${m.address} no draft (${res.skip})`);
        bump(`data_${res.skip}`);
        report.push(`${clip(m.question, 60)}: data scout: no draft (${res.skip})`);
        continue;
      }
      const v = precheckDraft({ draft: res.draft, market: m, state: st() });
      if (!v.ok) {
        log(`datascout: ${m.address} rejected (${v.reason})`);
        bump(v.reason);
        report.push(`${clip(m.question, 60)}: data scout: rejected (${v.reason})`);
        continue;
      }
      const ok = await createDraft(m, res.draft, v.hash, false, res.sourceName);
      if (ok) {
        made++;
        st().scouted = { ...(st().scouted ?? {}), [m.address]: now() };
      }
      report.push(`${clip(m.question, 60)}: data scout: ${ok ? "draft sent to you" : "dropped quietly (the quick-check said skip)"}`);
    }
    for (const m of metaPicks) {
      if ((st().metaCalls[day] ?? 0) >= cfg.metaMaxPerDay) break;
      if (pending().length >= cfg.maxPending) break;
      st().scouted = { ...(st().scouted ?? {}), [m.address]: now() };
      st().metaCalls[day] = (st().metaCalls[day] ?? 0) + 1;
      save();
      let res;
      const t0 = now();
      log(`scout: researching ${m.address} "${clip(m.question, 80)}"`);
      try {
        res = await meta.research(buildPrompt(m, day, st().sent?.[m.address] ?? []));
      } catch (e) {
        log(`scout: research failed for ${m.address}: ${e.message}`);
        report.push(`${clip(m.question, 60)}: research failed (${e.message})`);
        continue;
      }
      log(`scout: model answered for ${m.address} in ${Math.round((now() - t0) / 1000)}s (searched: ${res.searched}, ${res.citations.length} citation(s))`);
      const parsed = parseDraft(res.text);
      if (!parsed.ok) {
        log(`scout: ${m.address} no draft (${parsed.reason})`);
        bump(parsed.reason);
        report.push(`${clip(m.question, 60)}: ${parsed.reason}`);
        continue;
      }
      const v = await verifyDraft({ draft: parsed.draft, market: m, citations: res.citations, results: res.results, today: day, state: st(), fetchText });
      if (!v.ok) {
        log(`scout: ${m.address} fact-check rejected (${v.reason})`);
        bump(v.reason);
        report.push(`${clip(m.question, 60)}: rejected by the fact-check (${v.reason})`);
        continue;
      }
      const ok = await createDraft(m, parsed.draft, v.hash, v.weak === true);
      log(`scout: ${ok ? "draft created" : "draft dropped"} for ${m.address}`);
      report.push(`${clip(m.question, 60)}: ${ok ? "draft sent to you" : "dropped quietly (the quick-check said skip)"}`);
    }
    save();
    return report.join("\n");
  }

  function bump(reason) {
    const key = String(reason).split(":")[0];
    st().rejects = { ...(st().rejects ?? {}), [key]: (st().rejects?.[key] ?? 0) + 1 };
    save();
  }

  const draftButtons = (id) => [[{ text: "Approve and submit", callback_data: `ok:${id}` }, { text: "Skip", callback_data: `no:${id}` }]];
  const draftText = (d) => {
    const r = rateDraft({ note: d.note, fact: d.fact, link: d.link, question: d.question, weak: d.weak, quote: d.quote, official: Boolean(d.sourceName) }, today());
    const list = r.checks.map((c) => `${c.ok ? "YES" : "NO "}  ${c.text}`).join("\n");
    const by = d.sourceName ? `Found by: data scout (${d.sourceName}). The numbers were fetched and compared by code, not written by an AI.\n` : "";
    return `DRAFT ${d.id}${d.categoryLabel ? `  [${d.categoryLabel}]` : ""}\nMarket: ${clip(d.question, 220)}\nYES odds: ${Math.round((d.yes ?? 0) * 100)}%  |  This evidence points: ${String(d.direction).toUpperCase()}\nCutoff: ${d.cutoffAt ? lagos(Date.parse(d.cutoffAt)) + " Lagos" : "unknown"}\n${by}\nQUICK CHECK (${r.good} of ${r.total})\n${list}\nMy suggestion: ${r.verdict}\n(Hints only. Delphi's judge decides what pays.)\n\nNOTE THAT WILL BE SUBMITTED:\n${d.note}\n\nOpen the link first. Approving uses 1 of 3 slots on this market. Expires in 12 hours.`;
  };

  async function createDraft(m, d, hash, weak = false, sourceName = null) {
    const id = crypto.randomBytes(3).toString("hex");
    const note = composeNote(d);
    // the quick-check already says "skip" (two or more failures): do not bother you with it
    const pre = rateDraft({ note, fact: d.fact, link: d.source_url, question: m.question, weak, quote: d.quote, official: Boolean(sourceName) }, today());
    if (pre.good <= pre.total - 2) {
      st().factHashes = [...(st().factHashes ?? []), hash].slice(-300);
      bump("low_quick_check");
      log(`scout: ${m.address} dropped quietly (quick-check ${pre.good} of ${pre.total})`);
      save();
      return false;
    }
    const draft = { id, market: m.address, question: m.question, categoryLabel: m.categoryLabel, yes: m.yes, cutoffAt: m.cutoffAt, fact: d.fact, quote: d.quote, weak, sourceName, direction: d.direction, link: d.source_url, note, hash, createdAt: now(), status: "pending", key: idempotencyKey(m.address, note) };
    st().drafts = { ...(st().drafts ?? {}), [id]: draft };
    st().factHashes = [...(st().factHashes ?? []), hash].slice(-300);
    const sent = await tg.send(draftText(draft), draftButtons(id));
    draft.messageId = sent?.message_id ?? null;
    save();
    return true;
  }

  async function approve(draft) {
    draft.status = "approving";
    draft.approvingAt = now();
    save();
    try {
      const [terms, entry, limits] = await Promise.all([writer.terms(), writer.entryState(draft.market), delphi.limits()]);
      const decision = decideSubmit({
        now: now(),
        terms,
        entry,
        limits,
        localCount: st().counts?.[draft.market] ?? 0,
        direction: draft.direction,
        existingDirection: st().directions?.[draft.market],
      });
      if (!decision.ok) {
        draft.status = decision.reason === "terms_not_accepted" ? "pending" : "blocked";
        save();
        return decision.reason === "terms_not_accepted"
          ? `Not submitted: the terms are not accepted yet. Send /terms, read them, then /accept <version>. The draft stays here.`
          : `Not submitted: ${decision.reason}.`;
      }
      const sub = await writer.submit({ marketAddress: draft.market, note: draft.note, link: draft.link, key: draft.key });
      st().counts = { ...(st().counts ?? {}), [draft.market]: (st().counts?.[draft.market] ?? 0) + 1 };
      st().directions = { ...(st().directions ?? {}), [draft.market]: draft.direction };
      st().sent = { ...(st().sent ?? {}), [draft.market]: [...(st().sent?.[draft.market] ?? []), clip(draft.fact ?? draft.note, 220)].slice(-3) };
      draft.status = "submitted";
      draft.submissionId = sub?.id ?? null;
      save();
      return `Submitted. Submission ${String(sub?.id ?? "").slice(0, 8)} is ${sub?.status ?? "saved"}. I will tell you the verdict when it arrives.`;
    } catch (e) {
      // A timeout may still have saved it: the same Idempotency-Key makes pressing Approve again safe.
      draft.status = "pending";
      save();
      return `Submit failed (${e.message}). The draft is still here; you can press Approve again.`;
    }
  }

  async function handleCallback(cb) {
    const [action, id] = String(cb.data ?? "").split(":");
    const draft = st().drafts?.[id];
    if (!draft) return tg.answer(cb.id, "That draft no longer exists.");
    if (draft.status !== "pending") return tg.answer(cb.id, `Already ${draft.status}.`);
    if (now() - draft.createdAt > DRAFT_TTL_MS) {
      draft.status = "expired";
      save();
      return tg.answer(cb.id, "This draft expired.");
    }
    if (action === "no") {
      draft.status = "skipped";
      save();
      await tg.answer(cb.id, "Skipped.");
      if (draft.messageId) await tg.edit(draft.messageId, `SKIPPED ${draft.id}\n${clip(draft.question, 160)}`);
      return;
    }
    if (action === "ok") {
      await tg.answer(cb.id, "Checking and submitting...");
      const result = await approve(draft);
      if (draft.status === "pending") {
        // not sent (for example the terms are not accepted yet): keep the whole draft AND its buttons so you can tap again
        if (draft.messageId) await tg.edit(draft.messageId, `${draftText(draft)}\n\n>>> ${result}`, draftButtons(draft.id));
        else await tg.send(`${draftText(draft)}\n\n>>> ${result}`, draftButtons(draft.id));
      } else if (draft.messageId) {
        await tg.edit(draft.messageId, `${draft.status === "submitted" ? "SUBMITTED" : "NOT SUBMITTED"} ${draft.id}\n${clip(draft.question, 160)}\n\n${result}`);
      } else await tg.send(result);
    }
  }

  async function handleMessage(msg) {
    const text = String(msg.text ?? "").trim();
    const [cmd, ...rest] = text.split(/\s+/);
    switch (cmd.split("@")[0].toLowerCase()) {
      case "/start":
      case "/help":
        return tg.send("Lantern commands:\n/status  what is going on\n/scout  research now\n/drafts  show the drafts waiting for you again, with their buttons\n/market  show the raw data for one open market\n/pause and /resume  stop or restart scouting\n/terms  show the competition terms\n/accept <version>  accept them after you have read them\n\nNothing is ever submitted unless you press Approve on a draft.");
      case "/status": {
        const counts = st().counts ?? {};
        const used = Object.values(counts).reduce((a, b) => a + b, 0);
        const rej = Object.entries(st().rejects ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} x${v}`).join(", ") || "none yet";
        let lim = "unknown";
        try {
          const l = await delphi.limits();
          lim = `${l.submitsLeftThisHour} this hour, tier ${l.standing?.tier ?? "?"}`;
        } catch (e) {
          lim = `unreadable (${e.message})`;
        }
        return tg.send(`Status\nScout: ${meta ? (st().paused ? "PAUSED" : "on") : "off (no META_API_KEY)"}\nDrafts waiting: ${pending().length}\nSubmissions I sent: ${used} across ${Object.keys(counts).length} market(s) (prizes need 10 across 3+)\nResearch calls today: ${st().metaCalls?.[today()] ?? 0}/${cfg.metaMaxPerDay}\nCommon fact-check rejections: ${rej}\nSlots: ${lim}\nTime left: ${untilText(END_AT - now())} (closes ${lagos(END_AT)} Lagos)`);
      }
      case "/market": {
        // shows what the competition list really contains for one open market (public data), so the research prompt can use every useful field
        try {
          const all = await delphi.markets();
          const open = all.find((m) => (typeof m.evidenceOpen === "boolean" ? m.evidenceOpen : true));
          if (!open) return tg.send("No open market in the list right now.");
          const keys = Object.keys(open).join(", ");
          const raw = JSON.stringify(open, null, 1);
          return tg.send(`One open market, as the competition list gives it.\nFields: ${keys}\n\n${raw.length > 3000 ? raw.slice(0, 3000) + "\n...(cut)" : raw}`);
        } catch (e) {
          return tg.send(`Could not read the market list (${e.message}).`);
        }
      }
      case "/pause":
        st().paused = true;
        save();
        return tg.send("Scouting paused.");
      case "/resume":
        st().paused = false;
        save();
        return tg.send("Scouting resumed.");
      case "/scout": {
        if (scouting) return tg.send("A research run is already in progress. I will message you when it finishes.");
        await tg.send("Researching now. This can take a few minutes. You can keep using the bot meanwhile; I will message you when it is done.");
        // not awaited: the Telegram loop must stay free for taps and commands while the model searches
        scoutOnce({ force: true })
          .then((report) => { log(`scout (manual): ${report.replace(/\n/g, " | ")}`); return tg.send(report); })
          .catch((e) => { log(`scout (manual) error: ${e.message}`); return tg.send(`Research failed: ${e.message}`); });
        return;
      }
      case "/drafts": {
        const p = pending();
        if (!p.length) return tg.send("No drafts waiting.");
        for (const d of p) {
          const sent = await tg.send(draftText(d), draftButtons(d.id)); // a fresh copy, with buttons
          if (sent?.message_id) d.messageId = sent.message_id;
        }
        save();
        return;
      }
      case "/terms": {
        try {
          const t = await writer.terms();
          return tg.send(t.acceptedAt ? `The terms (version ${t.version}) are already accepted.` : `Read the evidence terms here:\n${t.url}\n\nIf you have read them and agree, send:\n/accept ${t.version}`);
        } catch (e) {
          return tg.send(`Could not read the terms (${e.message}).`);
        }
      }
      case "/accept": {
        try {
          const t = await writer.terms();
          if (t.acceptedAt) return tg.send("Already accepted.");
          if (rest[0] !== t.version) return tg.send(`Send exactly: /accept ${t.version}\n(only after you have read ${t.url})`);
          await writer.acceptTerms(t.version);
          return tg.send(`Terms ${t.version} accepted on your account, because you said so.`);
        } catch (e) {
          return tg.send(`Could not accept (${e.message}).`);
        }
      }
      default:
        return tg.send("Send /help for the commands.");
    }
  }

  async function handleUpdate(update) {
    if (!tg.isAdmin(update)) return; // anyone else is ignored without a reply
    if (update.callback_query) return handleCallback(update.callback_query);
    if (update.message?.text) return handleMessage(update.message);
  }

  return { scoutOnce, handleUpdate, handleCallback, handleMessage, approve, expireDrafts };
}

/** Long-poll Telegram forever. Offsets are kept in state so a restart never replays old taps. */
export async function runBot({ tg, store, handle, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), shouldStop = () => false }) {
  while (!shouldStop()) {
    const updates = await tg.updates(store.state.tgOffset ?? 0);
    if (updates === null) {
      await sleep(5000);
      continue;
    }
    for (const u of updates) {
      store.state.tgOffset = u.update_id + 1;
      store.save();
      try {
        await handle(u);
      } catch (e) {
        log(`update handler error: ${e.message}`);
      }
    }
  }
}
