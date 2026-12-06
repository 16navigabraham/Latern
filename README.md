# Lantern: Delphi evidence-mining kit

Lantern uses Delphi's official tooling (`gensyn-delphi-skills`) and adds a strategy file and safety rules.
It does not trade. It needs only your Delphi API key. It needs no private key, ETH or USDC.

**Deadline: 11 December 2026, 17:00 UTC (18:00 Lagos).**

## 0. Before anything: check the wallet (this is where people get stuck)

The docs say to register on DoraHacks with your **Delphi wallet**: the address on your **Delphi profile page** at delphi.fyi.
If you signed in to Delphi with MetaMask or another external wallet, your Delphi wallet is a **different address** from your MetaMask address.

1. Open delphi.fyi, open your profile, copy the wallet address shown there.
2. Compare it, character by character, with the wallet you registered on DoraHacks.
3. If they differ, fix the DoraHacks registration (edit it, or ask in the hackathon Q&A or the `agent-competition` Discord channel). Do not register a second wallet.

Registration and account creation take up to about 30 minutes to sync. A `404` before that is normal.

## 1. Set up (about 5 minutes)

```bash
git clone https://github.com/16navigabraham/Latern.git && cd Latern
./setup.sh                                          # creates ~/lantern-run
```

Then open `~/lantern-run/.env` in an editor **yourself** and set:

```
DELPHI_API_ACCESS_KEY=<your Mainnet key>
DELPHI_WALLET_ADDRESS=<your Delphi profile wallet>
DELPHI_AGENT_MODEL=<the model your agent uses>
```

Never paste the key into a chat, a screenshot or Discord. If it leaks, press Rotate Key on api-access.delphi.fyi.

## 2. Test (submits nothing)

```bash
cd ~/lantern-run
npm run evidence -- limits
```

| Answer | Meaning | What to do |
|---|---|---|
| Numbers (submissions left, daily cap) | It works | Go to step 3 |
| `404` | No evidence access yet | Wallet not registered on DoraHacks, or registered under 30 minutes ago. Wait, retry every 2 minutes. Do not regenerate the key |
| `401` or `403 no_delphi_account` | Key problem or wallet has no Delphi account | Sign in once at delphi.fyi the same way as on the API keys page, wait a minute, retry |
| `403 wallet_mismatch` | `.env` wallet is not the wallet the key was created with | Fix `DELPHI_WALLET_ADDRESS` |

## 3. Start the agent

```bash
cd ~/lantern-run
claude          # or your agent of choice, started in this folder
```

Paste the contents of `prompt.txt`. Lantern will check the account, show you the terms link, and ask before it accepts them. It drafts each submission for your approval until you say `auto`.

**Terms:** read them yourself at the link it shows, then say yes. Only you can accept them.

## 4. Safety built in

`.claude/settings.json` (copied by `setup.sh`) blocks the agent from reading `.env` and from running any trading, selling, redeem, liquidate, approval, bridge or faucet script.
This only works if you start the agent from `~/lantern-run`.

## 5. Keep the bug log

Every confusing error, doc gap or broken behaviour goes in `BUGLOG.md` and then to `npm run send-feedback`. Five $250 feedback bounties are paid for the most useful reports.

## 6. Keep costs down

Run short sessions. Stop when nothing new is found. Do not loop on one market.

## 7. Deploy the watcher to the Oracle VM (24/7 alerts)

The `watcher/` service runs on the same Oracle VM as QoreBills and claude-tools, deployed by GitHub Actions the same way.
It never trades, and it **never submits unless you press Approve** on a draft in Telegram (see section 8).
What the watcher does: Telegram alerts when a **new market** is listed (early evidence earns the most), when a market's **evidence cutoff is under 3 hours away**, when a **result or reward** arrives, a **daily summary** at 07:00 Lagos, deadline reminders, and a warning if the API starts failing (for example a wallet problem).

The VM has only 1 GB of memory, so the container is capped at 96 MB and has no dependencies.

**One-time setup, in this repo: Settings > Secrets and variables > Actions > New repository secret.** Add all four:

| Secret | Value |
|---|---|
| `DEPLOY_SSH_KEY` | the same private deploy key as the claude-tools and qorebills repos |
| `DELPHI_API_ACCESS_KEY` | your (new) Mainnet Delphi API key |
| `TELEGRAM_BOT_TOKEN` | from @BotFather: make a **new** bot, for example "Lantern alerts" |
| `ADMIN_TELEGRAM_ID` | your numeric Telegram id (the same one you used for QoreBills) |
| `META_API_KEY` | optional: turns on the research scout (section 8) |

Then open your new bot in Telegram and press **Start**, so it is allowed to message you.

Until all four secrets exist, the Deploy workflow skips the deploy with a notice instead of failing.
When they exist, go to Actions > Deploy > Run workflow (or push to `main`). On success the bot sends "Lantern watcher is online".

Check it on the VM:

```bash
ssh ubuntu@145.241.232.214 'docker ps --filter name=lantern-watcher; docker logs --tail 20 lantern-watcher'
```

To stop it: `ssh ubuntu@145.241.232.214 'cd ~/latern && docker compose down'`.
If the key is ever exposed, press Rotate Key on api-access.delphi.fyi, update the `DELPHI_API_ACCESS_KEY` secret, and re-run the Deploy workflow.

## 8. The scout: research with Meta, you approve every submission

With `META_API_KEY` set, the service researches for you using Meta's Muse Spark with its built-in web search (the Responses API `web_search` tool).
Nothing leaves the VM for Delphi until **you tap Approve**.

**How a draft is made**
1. Every hour, 06:00 to 22:00 Lagos, it picks up to 2 markets: open, YES odds 20 to 80%, at least 6 hours before the cutoff, slots left, newest listings first.
2. The model is asked for ONE dated, checkable fact, the exact sentence from the source page, and which way it points.
3. **Fact-check in code, before you see anything.** The draft is thrown away unless: the model actually retrieved that page; the page is not one the forecaster already reads; the VM can fetch the page itself; the quoted sentence is really on the page; the date is not in the future; it would not submit both sides of a market; it is not a repeat.
4. A draft arrives in Telegram with **Approve and submit** and **Skip** buttons. Open the link and check it yourself. Drafts expire after 12 hours. At most 3 drafts wait at once, so it never floods you.
5. On Approve, one more check runs (terms accepted, market still takes evidence, slots left, hourly limit, 3 per market, 1 if the account is Restricted), then the note and one link are submitted with an idempotency key, so a double tap or a retry never uses a second slot.

**Commands (only your chat works; anyone else is ignored)**

| Command | What it does |
|---|---|
| `/status` | scout state, drafts waiting, submissions sent (prizes need 10 across 3 or more markets), research calls today, slots, time left |
| `/scout` | research now |
| `/drafts` | list drafts waiting |
| `/pause`, `/resume` | stop or restart scouting |
| `/terms` | shows the terms link and version. It does **not** accept them |
| `/accept <version>` | accepts the terms, only after you typed the exact version. Read them first |

**Safety**
- A link from the model is treated as hostile: only http or https on ports 80 or 443, never a private, loopback or link-local address (so never the VM's own services), every redirect re-checked, 1.5 MB and 15 seconds at most.
- Only public information goes to Meta: a market question and public sources. The Delphi key and the Telegram token never go into a prompt, a log or a message.
- Caps: 24 research calls a day (`META_MAX_CALLS_PER_DAY`), 3 drafts waiting (`MAX_PENDING_DRAFTS`). Scouting stops when the competition closes.
- Honest limit: Meta says search-grounded answers are a strong starting point, not a final authority, and multi-source research is less dependable. Expect many markets to produce no draft, and many drafts to be priced in already. Skip freely: a skipped draft costs nothing.

