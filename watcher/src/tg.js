// Telegram, with buttons. Everything is addressed to ONE chat (the admin) and updates from anyone else are ignored.
export function createTelegram({ token, adminId }, fetchFn = fetch, log = console.log) {
  async function call(method, payload, timeoutMs = 20_000) {
    try {
      const res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const why = String(json?.description ?? "").slice(0, 120).split(token).join("[token]");
        log(`telegram ${method} failed: ${res.status} ${why}`.trim());
        return null;
      }
      return json.result ?? null;
    } catch (e) {
      log(`telegram ${method} error: ${e.name}`); // never the message or URL: they contain the token
      return null;
    }
  }
  return {
    send: (text, buttons) =>
      call("sendMessage", {
        chat_id: adminId,
        text: String(text).slice(0, 3900),
        disable_web_page_preview: true,
        ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
      }),
    // editing without buttons REMOVES them in Telegram, so pass them again whenever the message should stay tappable
    edit: (messageId, text, buttons) =>
      call("editMessageText", {
        chat_id: adminId,
        message_id: messageId,
        text: String(text).slice(0, 3900),
        disable_web_page_preview: true,
        ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
      }),
    // registers the "/" menu that Telegram shows when you type a slash
    setCommands: (commands) => call("setMyCommands", { commands }),
    answer: (callbackId, text) => call("answerCallbackQuery", { callback_query_id: callbackId, text: String(text ?? "").slice(0, 190) }),
    updates: (offset) => call("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, 40_000),
    isAdmin: (update) => {
      const from = update?.message?.from?.id ?? update?.callback_query?.from?.id;
      const chat = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
      return String(from) === String(adminId) && String(chat) === String(adminId);
    },
  };
}
