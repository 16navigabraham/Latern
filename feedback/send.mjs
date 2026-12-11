// Sends the end-of-run feedback report to Delphi, once.
//   DELPHI_API_ACCESS_KEY  Mainnet API key (a repository secret; never printed)
//   WALLET                 the wallet the key was created with (public address)
//   DRY_RUN                "true" checks the report and the settings and sends nothing
//   REPORT_FILE            optional, defaults to feedback/end-of-run.md
//   FEEDBACK_URL           optional, defaults to the live endpoint (tests point it at a local server)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_URL = "https://feedback.delphi.fyi";
const AREAS = ["api", "keys", "markets", "judging", "rewards", "docs", "site", "other"];

/** The file is "title: <one line>", a blank line, then the text. */
export function parseReport(md) {
  const m = /^title:\s*(.+?)\r?\n\r?\n([\s\S]+?)\s*$/.exec(md);
  if (!m) throw new Error('report must start with "title: ..." then a blank line, then the text');
  return { title: m[1].trim(), text: m[2].trim() };
}

export function buildPayload({ title, text, wallet, area = "other" }) {
  if (!AREAS.includes(area)) throw new Error(`area must be one of ${AREAS.join(", ")}`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet ?? "")) throw new Error("wallet must look like 0x followed by 40 hex characters");
  if (!title || title.length > 120) throw new Error(`title must be 1 to 120 characters (got ${title?.length ?? 0})`);
  if (!text || text.length > 4000) throw new Error(`text must be 1 to 4,000 characters (got ${text?.length ?? 0})`);
  return { wallet, area, title, text };
}

async function readBody(res) {
  const t = await res.text();
  try { return JSON.parse(t); } catch { return t; }
}

export async function run(env, log = console.log) {
  const base = (env.FEEDBACK_URL || DEFAULT_URL).replace(/\/$/, "");
  const file = env.REPORT_FILE || fileURLToPath(new URL("./end-of-run.md", import.meta.url));
  const payload = buildPayload({ ...parseReport(readFileSync(file, "utf8")), wallet: env.WALLET });
  const key = env.DELPHI_API_ACCESS_KEY;
  if (!key) throw new Error("DELPHI_API_ACCESS_KEY is not set");
  log(`Report ok: area=${payload.area}, title ${payload.title.length} chars, text ${payload.text.length} chars, key set, wallet shape ok.`);
  if (String(env.DRY_RUN).toLowerCase() !== "false") {
    log("Dry run: nothing was sent. Run again with dry_run unticked to send it.");
    return "dry";
  }
  const headers = { "x-api-key": key, "X-Agent-Id": "lantern" };
  // Once only: if an entry with this title is already stored for this key, stop. If the list cannot be read, stop too.
  const listRes = await fetch(`${base}/v1/feedback?mine=1`, { headers });
  const listBody = await readBody(listRes);
  if (!listRes.ok) throw new Error(`could not read your existing feedback (HTTP ${listRes.status}); nothing was sent`);
  if (JSON.stringify(listBody).includes(payload.title)) {
    log("Already sent: an entry with this title exists for your key. Nothing was sent.");
    return "already";
  }
  const res = await fetch(`${base}/v1/feedback`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await readBody(res);
  if (!res.ok) throw new Error(`feedback not stored (HTTP ${res.status}): ${typeof body === "object" ? (body.message ?? body.error ?? "") : String(body).slice(0, 200)}`);
  log(`Feedback stored. id=${body?.id ?? "?"} createdAt=${body?.createdAt ?? "?"}`);
  return "sent";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run(process.env).catch((e) => { console.error(`FAILED: ${e.message}`); process.exit(1); });
}
