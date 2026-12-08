// Fetches a public web page for fact-checking. The address comes from an AI model, so treat it as hostile:
// only http/https on the standard ports, never a private, loopback or link-local address (the VM's
// internal services and cloud metadata live there), every redirect re-checked, size and time capped.
import dns from "node:dns/promises";
import net from "node:net";

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb")) return true; // link-local
    if (x.startsWith("fc") || x.startsWith("fd")) return true; // unique local
    const m = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4 mapped
    if (m) return isPrivateIp(m[1]);
    if (x.startsWith("ff")) return true;
    return false;
  }
  return true; // not an IP at all: refuse
}

export async function assertPublicUrl(raw, lookup = dns.lookup) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("bad_url");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad_scheme");
  if (u.username || u.password) throw new Error("credentials_in_url");
  if (u.port && !["80", "443"].includes(u.port)) throw new Error("bad_port");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("private_address");
    return u;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) throw new Error("private_address");
  const addrs = await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("private_address");
  return u;
}

export async function safeFetchText(raw, { fetchFn = fetch, lookup = dns.lookup, timeoutMs = 15_000 } = {}) {
  let url = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = await assertPublicUrl(url, lookup);
    const res = await fetchFn(u.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; lantern-watcher/1.0)", Accept: "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), u).toString();
      continue;
    }
    if (!res.ok) throw new Error(`http_${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/|html|xml|json/i.test(type)) throw new Error("not_text");
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error("too_large");
    return { url: u.toString(), text: new TextDecoder("utf-8", { fatal: false }).decode(buf) };
  }
  throw new Error("too_many_redirects");
}

const MAX_JSON_BYTES = 3_000_000;

/**
 * Fetches a JSON document from an official data API. Stricter than safeFetchText: https only, the host must be on the
 * caller's allow-list, redirects are refused (an API that redirects is not the endpoint we tested), size and time capped.
 */
export async function safeFetchJson(raw, { allowHosts, fetchFn = fetch, lookup = dns.lookup, timeoutMs = 15_000 } = {}) {
  const u = await assertPublicUrl(raw, lookup);
  if (u.protocol !== "https:") throw new Error("bad_scheme");
  if (!allowHosts || !allowHosts.has(u.hostname.toLowerCase())) throw new Error("host_not_allowed");
  const res = await fetchFn(u.toString(), {
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "lantern-watcher/1.0 (evidence research)", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  if (!/json/i.test(res.headers.get("content-type") ?? "")) throw new Error("not_json");
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_JSON_BYTES) throw new Error("too_large");
  try {
    return JSON.parse(new TextDecoder("utf-8").decode(buf));
  } catch {
    throw new Error("bad_json");
  }
}

const MAX_TEXT_BYTES = 1_000_000;

/** Plain-text document from an allow-listed official host (for example a project's release schedule on raw.githubusercontent.com). Same strictness as safeFetchJson. */
export async function safeFetchAllowedText(raw, { allowHosts, fetchFn = fetch, lookup = dns.lookup, timeoutMs = 15_000 } = {}) {
  const u = await assertPublicUrl(raw, lookup);
  if (u.protocol !== "https:") throw new Error("bad_scheme");
  if (!allowHosts || !allowHosts.has(u.hostname.toLowerCase())) throw new Error("host_not_allowed");
  const res = await fetchFn(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "lantern-watcher/1.0 (evidence research)", Accept: "text/plain,text/markdown;q=0.9,*/*;q=0.5" } });
  if (!res.ok) throw new Error(`http_${res.status}`);
  if (!/text\//i.test(res.headers.get("content-type") ?? "")) throw new Error("not_text");
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_TEXT_BYTES) throw new Error("too_large");
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}
