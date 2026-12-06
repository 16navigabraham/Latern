// A tiny read-only client. It makes GET requests only. The key goes in the Authorization header and is never logged.
const UA = "lantern-watcher/1.0";

export class DelphiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createDelphi(cfg, fetchFn = fetch) {
  async function getJson(url, auth) {
    const headers = { "User-Agent": UA, Accept: "application/json", "X-Agent-Id": cfg.agentId, "X-Agent-Harness": "lantern-watcher" };
    if (auth) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const res = await fetchFn(url, { method: "GET", headers, signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const code = json?.error?.code ?? (text.trimStart().startsWith("<") ? "html_response" : "error");
      // never include the response body, so nothing from the API or a header can land in the logs
      throw new DelphiError(res.status, code, `${res.status} ${code}`);
    }
    return json;
  }
  return {
    async markets() {
      const body = await getJson(`${cfg.siteUrl}/markets.json`, false);
      return Array.isArray(body) ? body : body?.markets ?? [];
    },
    limits: () => getJson(`${cfg.evidenceUrl}/limits`, true),
    async submissions() {
      const body = await getJson(`${cfg.evidenceUrl}/submissions?limit=50`, true);
      return body?.items ?? [];
    },
  };
}
