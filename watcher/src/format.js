// Plain-text messages (no Telegram markup, so nothing in a market question can break formatting).
export const END_AT = Date.parse("2026-12-11T17:00:00Z"); // competition closes

const pad = (n) => String(n).padStart(2, "0");

/** "11 Dec 18:00" in Lagos time (UTC+1, no DST). */
export function lagos(ms) {
  const d = new Date(ms + 3600_000);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${d.getUTCDate()} ${mon} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function untilText(ms) {
  if (ms <= 0) return "now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** USDC base units (6 decimals) as a string like "1.25". */
export function usdc(base) {
  if (base === null || base === undefined || base === "") return "0";
  try {
    const n = BigInt(String(base));
    const whole = n / 1000000n;
    const frac = String(n % 1000000n).padStart(6, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac.slice(0, 4)}` : String(whole);
  } catch {
    return "?";
  }
}

const clip = (s, n) => (String(s ?? "").length > n ? String(s).slice(0, n - 1) + "…" : String(s ?? ""));

const pct = (y) => (typeof y === "number" ? `${Math.round(y * 100)}%` : "?");

export function marketLine(m) {
  const band = typeof m.yes === "number" && m.yes >= 0.2 && m.yes <= 0.8 ? " (in the 20-80% band)" : "";
  return `${clip(m.question, 200)}\nYES odds ${pct(m.yes)}${band}\n${m.address}`;
}

const ZERO_PAY = {
  below_minimum: "Accepted, but it moved the forecast too little to pay. Do not resend it: find a different fact or market.",
  daily_cap: "Accepted, but your daily reward cap was reached. Slow down.",
  pot_empty: "Accepted, but this market's reward pot is empty. Pick another market.",
};

export function fmt(alert, now = Date.now()) {
  switch (alert.type) {
    case "first_run":
      return `Lantern watcher is online.\n${alert.open} market(s) currently take evidence. I will tell you when a new one is listed, when a cutoff is close, and when a result arrives.\nThe competition closes ${lagos(END_AT)} Lagos.`;
    case "new_market":
      return `NEW MARKET: act early, first evidence earns most.\n${marketLine(alert.market)}\nEvidence cutoff: ${alert.market.cutoffAt ? lagos(Date.parse(alert.market.cutoffAt)) + " Lagos" : "unknown"}\nPots: ${alert.market.pots}`;
    case "cutoff_soon":
      return `CUTOFF SOON (${untilText(Date.parse(alert.market.cutoffAt) - now)}):\n${marketLine(alert.market)}`;
    case "result": {
      const lines = (alert.submission.markets ?? []).map((l) => {
        const b = l.bounty ? `${usdc(l.bounty.amount)} USDC (${l.bounty.state})` : "no reward";
        const why = l.zeroPayReason ? `\n  ${ZERO_PAY[l.zeroPayReason] ?? l.zeroPayReason}` : "";
        const later = l.settlementUpTo && l.settlementUpTo !== "0" ? `\n  Can still earn up to ${usdc(l.settlementUpTo)} USDC when the market settles.` : "";
        return `- ${l.verdict ?? "no verdict"}: ${b}${why}${later}${l.reason ? `\n  Judge: ${clip(l.reason, 160)}` : ""}`;
      });
      const note = alert.submission.note ? `\nYou sent: ${clip(String(alert.submission.note).replace(/\s+/g, " "), 200)}` : "";
      return `RESULT: submission ${alert.submission.id.slice(0, 8)} is ${alert.submission.status}${note}\n${lines.join("\n") || "(no market lines)"}`;
    }
    case "health_down":
      return `PROBLEM: the Delphi API has failed ${alert.count} checks in a row (${alert.reason}).\n404 usually means the wallet is not registered on DoraHacks yet (or under 30 min ago). 401 or 403 means a key or wallet-account problem. Do not regenerate the key unless the docs say so.`;
    case "health_up":
      return "Recovered: the Delphi API is answering again.";
    case "deadline":
      return `DEADLINE: ${untilText(END_AT - now)} left. The competition closes ${lagos(END_AT)} Lagos.`;
    case "digest":
      return `Daily summary\nOpen markets: ${alert.open}\nSubmissions this hour left: ${alert.left ?? "?"}\nSubmissions so far: ${alert.total ?? "?"}\nTime left: ${untilText(END_AT - now)}`;
    default:
      return JSON.stringify(alert).slice(0, 500);
  }
}
