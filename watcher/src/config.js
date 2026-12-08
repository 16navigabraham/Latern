const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export function loadConfig(env = process.env) {
  return {
    apiKey: env.DELPHI_API_ACCESS_KEY ?? "",
    evidenceUrl: (env.DELPHI_EVIDENCE_URL ?? "https://delphi.fyi/v1").replace(/\/$/, ""),
    siteUrl: (env.COMPETITION_SITE_URL ?? "https://competition.delphi.fyi").replace(/\/$/, ""),
    agentId: env.DELPHI_AGENT_ID ?? "Lantern",
    telegramToken: env.TELEGRAM_BOT_TOKEN ?? "",
    adminId: env.ADMIN_TELEGRAM_ID ?? "",
    stateFile: env.STATE_FILE ?? "/app/data/state.json",
    marketsEverySec: num(env.MARKETS_EVERY_SEC, 300),
    accountEverySec: num(env.ACCOUNT_EVERY_SEC, 600),
    healthPort: num(env.HEALTH_PORT, 8789),
    metaKey: env.META_API_KEY ?? "",
    metaModel: env.META_MODEL ?? "muse-spark-1.3",
    scoutEveryMin: num(env.SCOUT_EVERY_MIN, 15),
    scoutFromUtc: num(env.SCOUT_FROM_UTC, 5), // 06:00 Lagos
    scoutToUtc: num(env.SCOUT_TO_UTC, 21), // 22:00 Lagos
    maxPending: num(env.MAX_PENDING_DRAFTS, 3),
    metaMaxPerDay: num(env.META_MAX_CALLS_PER_DAY, 0), // Meta research is OFF by default (it uses shared credits); the data scout never calls Meta. Set META_MAX_CALLS_PER_DAY to turn it on,
    // sports facts (form, results) are widely reported and almost always priced in: skipped by default
    scoutSkipCategories: String(env.SCOUT_SKIP_CATEGORIES ?? "sport").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
    version: env.DEPLOY_SHA ? String(env.DEPLOY_SHA).slice(0, 7) : "dev",
  };
}
