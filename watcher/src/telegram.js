// Sends a message to one chat only (the admin). If no token is set, it logs instead.
export function createNotifier({ token, adminId }, fetchFn = fetch, log = console.log) {
  return async function notify(text) {
    if (!token || !adminId) {
      log(`[no telegram configured] ${text.replace(/\n/g, " | ")}`);
      return false;
    }
    try {
      const res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: adminId, text: text.slice(0, 3900), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        // Telegram's own reason (for example "chat not found") helps and never contains the token; the URL does, so it is not logged.
        let why = "";
        try {
          why = String((await res.json())?.description ?? "").slice(0, 120);
        } catch {
          /* no JSON body */
        }
        if (token) why = why.split(token).join("[token]");
        log(`telegram send failed: ${res.status} ${why}`.trim());
      }
      return res.ok;
    } catch (e) {
      log(`telegram send error: ${e.name}`); // never print e.message or the URL
      return false;
    }
  };
}
