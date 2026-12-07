// Meta Model API, Responses API with the built-in web_search tool.
// Sends only public information (a market question and public sources). Never the Delphi key.
export class MetaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Pull the answer text, the cited URLs and the raw search hits out of a Responses API reply. */
export function parseResponse(json) {
  const out = { text: "", citations: [], results: [], searched: false };
  for (const item of json?.output ?? []) {
    if (item.type === "web_search_call") {
      out.searched = true;
      for (const r of item.results ?? []) if (r?.url) out.results.push({ url: r.url, title: r.title ?? "", snippet: r.snippet ?? "" });
    }
    if (item.type === "message") {
      for (const block of item.content ?? []) {
        if (block.type !== "output_text") continue;
        out.text += (out.text ? "\n" : "") + (block.text ?? "");
        for (const a of block.annotations ?? []) if (a.type === "url_citation" && a.url) out.citations.push({ url: a.url, title: a.title ?? "" });
      }
    }
  }
  return out;
}

export function createMeta({ apiKey, model = "muse-spark-1.3" }, fetchFn = fetch) {
  return {
    model,
    async research(input) {
      const body = {
        model,
        input,
        tools: [{ type: "web_search", search_context_size: "medium" }],
        include: ["web_search_call.results"],
      };
      let lastStatus = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetchFn("https://api.meta.ai/v1/responses", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(240_000),
        });
        lastStatus = res.status;
        if (res.ok) return parseResponse(await res.json());
        if (res.status !== 429 && res.status < 500) break;
        await new Promise((r) => setTimeout(r, 4000));
      }
      // status only: a response body or header must never reach the logs
      throw new MetaError(lastStatus, `meta api ${lastStatus}`);
    },
  };
}
