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
    version: env.DEPLOY_SHA ? String(env.DEPLOY_SHA).slice(0, 7) : "dev",
  };
}
