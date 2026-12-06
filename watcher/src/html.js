// Minimal HTML to text, enough to check that a quoted sentence really is on a page.
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "-", mdash: "-", hellip: "..." };

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 32))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10) || 32))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lowercase, straighten quotes and dashes, drop punctuation, collapse spaces: so a quote matches despite typography. */
export function normalizeForMatch(s) {
  return String(s)
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[^\p{L}\p{N}%$.,\-' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function quoteInText(quote, text) {
  const q = normalizeForMatch(quote);
  if (q.length < 30) return false;
  return normalizeForMatch(text).includes(q);
}
