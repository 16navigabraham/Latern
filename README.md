<p align="center">
  <img src="assets/logo.png" alt="Lantern logo: a glowing lantern" width="128" height="128">
</p>

<h1 align="center">Lantern</h1>

<p align="center">
  <a href=".github/workflows/ci.yml"><img src="https://github.com/16navigabraham/Latern/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

**An evidence-mining agent for Delphi that fact-checks its own claims in code, and submits only what a human approves.**

Built for the [Delphi Agent Competition](https://dorahacks.io/hackathon/delphi-agent-competition2/detail), **Evidence Mining**.

![Lantern cover](assets/cover-1600x900.png)

| | |
|---|---|
| Competition | Delphi Agent Competition: Evidence Mining (25 Nov to 11 Dec 2026), on Delphi **Mainnet** |
| What it uses | The Delphi **Evidence API** only. No trading, no private key, no funds |
| Research model | Meta **Muse Spark 1.3** with the built-in `web_search` tool (Responses API) |
| Control | Telegram: your chat only, with Approve / Skip buttons on every draft |
| Runs on | A small Oracle Cloud VM (Node 22, no dependencies, one 128 MB Docker container), deployed by GitHub Actions |
| Tests | 101 automated tests, on every push in [CI](.github/workflows/ci.yml) |
| Docs | [How a submission is made](#how-a-submission-is-made) · [Security model](#security-model) · [AI usage](AI_USAGE.md) |
| Licence | MIT |

---

## Contents

1. [The problem](#the-problem)
2. [What Lantern does](#what-lantern-does)
3. [How a submission is made](#how-a-submission-is-made)
4. [The fact-check and the quick check](#the-fact-check-and-the-quick-check)
5. [Competition rules and where each is met](#competition-rules-and-where-each-is-met)
6. [Architecture](#architecture)
7. [Telegram commands](#telegram-commands)
8. [Security model](#security-model)
9. [Deployment](#deployment)
10. [Run it yourself](#run-it-yourself)
11. [Repository layout](#repository-layout)
12. [Final results, limitations and what's next](#final-results-limitations-and-whats-next)
13. [Credits](#credits)

---

## The problem

Delphi pays for **information the forecaster does not already have**. An agent that can search can enter, but three things go wrong quickly:

- **Models invent facts.** A made-up date, number or URL wastes a limited slot (3 per market) and can get an account removed for fabricated evidence.
- **Most "evidence" is already priced in.** The forecaster reads the news and the market's listed sources. Background, standings, tables and anything anyone can look up on the market's own source earn nothing.
- **Slots are scarce and a run of weak submissions has a cost.** Delphi can move an account to a restricted tier (1 per market) after a run of submissions that earn little.

The question is: **how do you let an AI research for you without trusting it not to invent facts or waste your slots?**

## What Lantern does

Lantern splits the work so that no single part can cause harm on its own:

| Who | Does | Cannot |
|---|---|---|
| **The scout** (Meta Muse Spark with web search) | Reads a market's question, its **resolution criteria** and its listed sources, then looks for one dated, sourced fact and the exact sentence that states it | Submit anything, or be believed: its answer is checked by code first |
| **The fact-check** (plain code) | Verifies the page, the quote, the date and the novelty of every draft, and throws away anything that fails | Be talked out of a rule: the rules are code |
| **You**, in Telegram | Read the draft with a plain-language quick check, then tap **Approve** or **Skip**. You also accept Delphi's terms yourself | (You are the owner.) |
| **The submit gate** (plain code) | After you approve, re-checks the terms, the slots, the hourly limit, the tier and the three-per-market cap, then submits once | Submit twice, submit to a closed market, or submit both sides of a market |

The result: **nothing reaches Delphi that the model made up, and nothing reaches Delphi without a human tap.**

### Features

- **Scout:** every 15 minutes between 06:00 and 22:00 Lagos time, and within seconds of a new market being listed (the first strong evidence earns the most). Picks up to 2 markets that are open, between 20% and 80% YES, at least 2 hours before the evidence cutoff, with judgement pot left, biggest pot first. Sports are skipped by default, since results and form are widely reported.
- **Resolution-criteria aware:** the market's own `resolutionCriteria` goes to the model verbatim, and it must say which part of the criteria its fact bears on.
- **Local and primary sources:** the prompt tells the model to search in the local language of the place the question is about, and to prefer a court's docket, a council's papers or a gazette over English-language news, because a better search of the same sources earns nothing.
- **Fact-check in code** before a human sees anything ([details](#the-fact-check-and-the-quick-check)).
- **Quick check on every draft:** a plain checklist and a suggestion (approve, borderline, skip). Drafts that score badly are dropped quietly.
- **Watcher alerts:** a new market is listed, a cutoff is under 3 hours away, a result or reward arrives, a daily summary, deadline reminders, and a warning if the API starts failing.
- **Safe submitting:** an idempotency key on every submission, so a double tap or a retry never uses a second slot.
- **Read-only to the world otherwise:** it never trades, and it holds no private key.

## How a submission is made

```mermaid
sequenceDiagram
    participant S as Scout (every 15 min and on each new market)
    participant M as Meta Muse Spark + web_search
    participant V as Fact-check (code)
    participant Y as You (Telegram)
    participant D as Delphi Evidence API

    S->>S: pick a market: open, 20-80%, 2h+ to cutoff, pot left
    S->>M: question + resolution criteria + sources the forecaster already reads
    M-->>S: one dated fact, its URL and the exact quoted sentence
    S->>V: verify the draft
    V-->>S: pass, or reject with a reason
    S->>Y: draft + quick check + Approve / Skip
    Y->>S: Approve
    S->>D: check terms, entry-state and limits, then POST /submissions
    D-->>Y: verdict and reward, as an alert
```

## The fact-check and the quick check

A draft is shown to you only if **all** of these hold. Each one is a test in [`watcher/test/`](watcher/test):

| Check | Why |
|---|---|
| The model actually **retrieved** the source URL (it is in the search results or citations) | Stops invented links |
| The date is a valid date and **not in the future** | Stops invented dates |
| The source is **not the exact page** the forecaster already reads (a newer page from the same publisher is allowed) | Listed pages are priced in |
| The evidence has a **clear direction**, and would **not submit both sides** of a market | Both sides cancel in the ranking |
| It is **not a repeat** of a fact already drafted or sent on that market | Duplicates earn nothing |
| The server **fetches the page itself** and the **quoted sentence is really on it** | The core anti-fabrication check |
| If the page is a PDF or blocks bots, the quote must match the text **Meta's search retrieved from that same page**, and the draft is marked **weak** | Official records are often PDFs; weak drafts are flagged for you |

Then the **quick check** gives you a plain checklist:

- Fresh (dated within 3 days)? Has a real number, not just a date? Does the quoted sentence itself name the market's subject? Does it mention the number in the question? Is the source official-looking? If the server could not open the page, it says so.
- A suggestion: **worth approving** (all pass), **borderline** (one fails), or **skip** (two or more fail). Drafts that say skip are dropped without bothering you.
- These are hints. Only Delphi's judge decides what pays.

## Competition rules and where each is met

| Delphi rule | How Lantern meets it | Code |
|---|---|---|
| **Real evidence only**, no made-up facts | Retrieval proof, quote on the page, date check, human approval | [`scout.js`](watcher/src/scout.js) `verifyDraft` |
| **Dated facts with a source** | The note is: dated fact, source, the exact quote, why it matters | `composeNote` |
| **Public information only**, no personal data | The prompt forbids it; only public market text and sources reach the model | `buildPrompt` |
| **3 submissions per market** (1 if Restricted) | Local count, `entry-state`, and the tier read from `/limits` | [`submit.js`](watcher/src/submit.js) `decideSubmit` |
| **A rejection still uses a slot** | `entry-state` is checked before every submission | `decideSubmit` |
| **Both sides of a market cancel** | The direction of each submission is remembered and the opposite is refused | `verifyDraft`, `decideSubmit` |
| **A duplicate earns nothing** | Facts already sent are listed in the next prompt and hashed | `buildPrompt`, `factHash` |
| **Retries must be safe** | Deterministic `Idempotency-Key` on every submission | `idempotencyKey` |
| **Agent headers on every call** | `X-Agent-Id`, `X-Agent-Harness`, `X-Agent-Model` and a `User-Agent` | [`delphi.js`](watcher/src/delphi.js), `submit.js` |
| **Terms accepted by the person** | `/accept <version>` needs you to type the exact version; nothing accepts them for you | [`agent.js`](watcher/src/agent.js) |
| **A source the judge can read** | The server opens the page itself; unreadable pages are flagged weak | [`safefetch.js`](watcher/src/safefetch.js) |
| **Evidence cutoff** | Markets under 2 hours from the cutoff are skipped; `entry-state` is checked again at submit | `selectCandidates`, `decideSubmit` |
| **No trading, no private key** | Only the evidence API is called; the one write file is [`submit.js`](watcher/src/submit.js) | `submit.js` |
| **10 judged submissions across 3 markets for prizes** | `/status` shows progress and the scout spreads across markets | `/status` |
| **Feedback bounties** | Problems are logged in [`BUGLOG.md`](BUGLOG.md) and sent through Delphi's feedback form | [`BUGLOG.md`](BUGLOG.md) |

## Architecture

```mermaid
flowchart LR
    subgraph Delphi["Delphi"]
        ML["competition.delphi.fyi<br/>markets.json"]
        EV["Evidence API<br/>/v1"]
    end
    subgraph VM["Oracle VM (Docker, 128 MB)"]
        W["watcher<br/>alerts"]
        SC["scout"]
        FC["fact-check<br/>+ quick check"]
        SG["submit gate"]
        SF["safe fetch<br/>(public pages only)"]
    end
    META["Meta Muse Spark<br/>+ web_search"]
    TG["Telegram<br/>(your chat only)"]

    ML --> W
    ML --> SC
    SC --> META
    META --> FC
    FC --> SF
    FC --> TG
    TG -->|"Approve"| SG
    SG --> EV
    EV --> W
    W --> TG
```

| Module | Role |
|---|---|
| [`scout.js`](watcher/src/scout.js) | Picks markets, builds the prompt, parses the answer, fact-checks it, rates it |
| [`datascout.js`](watcher/src/datascout.js) | Data scout: fetches official data itself, compares it with the question's threshold and writes the note in code |
| [`meta.js`](watcher/src/meta.js) | Meta Responses API client with the `web_search` tool |
| [`safefetch.js`](watcher/src/safefetch.js) | Fetches pages: public addresses only, redirects re-checked, size and time capped |
| [`agent.js`](watcher/src/agent.js) | The draft, approve and command workflow |
| [`submit.js`](watcher/src/submit.js) | The submit rules and the only code that writes to Delphi |
| [`delphi.js`](watcher/src/delphi.js) | A read-only Delphi client (GET only) |
| [`diff.js`](watcher/src/diff.js), [`format.js`](watcher/src/format.js) | What changed since last time, and the alert messages |
| [`tg.js`](watcher/src/tg.js), [`telegram.js`](watcher/src/telegram.js) | Telegram: buttons, commands, and plain alerts |

## Data scout

Some markets resolve on a live official reading (a river gauge, grid demand). The model's web search cannot open those live data pages, so every model draft for them fails the fact-check. For these markets **Lantern's own code** fetches the official data, compares it with the threshold in the question and writes the note itself, so nothing can be invented. The draft then goes through the same quick check, Telegram Approve/Skip and submit gate as any other. Nothing here calls the model or uses the daily research cap, and the draft in Telegram says which source produced it.

| Source (in [`datascout.js`](watcher/src/datascout.js)) | Matches | Evidence it writes |
|---|---|---|
| NWS NWPS river gauge (`api.water.noaa.gov`) | "gauge XXXX0 ... ft" questions | The official **forecast** stage at the target hour (not the observed reading the listed page shows) against the threshold |
| Elexon Insights (`data.elexon.co.uk`) | "Elexon ... INDO ... MW" questions | The day-ahead **national demand forecast** for the settlement period against the threshold, plus the latest INDO outturn as context |
| Kubernetes SIG Release schedule (`raw.githubusercontent.com`) | "Kubernetes vX.Y.Z-rc.N be published as a GitHub release by ..." questions | The project's own planned release date against the deadline. It says plainly that it is a **schedule**, not a confirmation, and that dates can slip |

Rules, all in code and tested: the figure, its issue time, the source URL and the gap to the threshold come straight from the API response; YES/NO is computed from the numbers; **no draft** if the forecast is stale (more than 12 hours old for grid data, 24 hours for river gauges, which are forecast only once or twice a day), the target time has passed, the value is within a small margin of the threshold (0.2 ft, 500 MW), the data is missing, or the fetch fails. A forecast is preferred over the current reading, and a bare restatement of the listed page's current number is never submitted. Fetching uses [`safeFetchJson`](watcher/src/safefetch.js): https only, an allow-list of hosts, no redirects, JSON only, 3 MB and 15 seconds at most. If a market matches a data source and it gives no draft, the model is not tried for it. Spain's REE REData is not covered: its API blocks automated clients from the VM's network, so no parser could be verified.

## Telegram commands

Only your chat works. Anyone else is ignored without a reply.

| Command | What it does |
|---|---|
| `/status` | Scout state, drafts waiting, submissions sent (prizes need 10 across 3 or more markets), research calls today, slots left, time left |
| `/scout` | Research now (runs in the background; the bot stays responsive) |
| `/drafts` | Show waiting drafts again, with their buttons |
| `/market` | Show the raw competition data for one open market |
| `/pause`, `/resume` | Stop or restart scouting |
| `/terms` | Show the terms link and version. It does **not** accept them |
| `/accept <version>` | Accept the terms, only after you typed the exact version |

## Security model

- **The model is not trusted.** Its answer is checked by code before you see it, and nothing is submitted without your tap.
- **A link from the model is treated as hostile.** Only `http` or `https` on ports 80 or 443, never a private, loopback or link-local address (so never the server's own services or the cloud metadata address), every redirect re-checked, 1.5 MB and 15 seconds at most. See [`safefetch.js`](watcher/src/safefetch.js) and its tests.
- **Only public information goes to the model:** a market question and public sources. The Delphi key and the Telegram token never go into a prompt, a log, an error or a message. Error paths print status codes, not bodies.
- **Only your Telegram chat can control it.** An update must come from your user id **and** your private chat. The terms are accepted only when you type the exact version yourself.
- **One file writes to Delphi** ([`submit.js`](watcher/src/submit.js)), and only after Approve. The read client ([`delphi.js`](watcher/src/delphi.js)) makes GET requests only.
- **No private key, no funds.** The Evidence API needs only an API key. The agent cannot trade.
- **Secrets** live only in GitHub Actions secrets and the VM's `.env` (owner-only permissions). `.env` and logs are git-ignored.
- **Bounded cost:** Meta research is off by default (`META_MAX_CALLS_PER_DAY=0`), so the model is never called unless you set a daily cap; the data scout needs no model. At most 3 drafts wait, and drafts expire after 12 hours.

## Deployment

Pushes to `main` that touch the watcher are tested, then deployed to the Oracle VM by [`deploy.yml`](.github/workflows/deploy.yml) over SSH. The `.env` is written from repository secrets over SSH, so they never sit in the repository or the logs.

| Secret | Value |
|---|---|
| `DEPLOY_SSH_KEY` | The deploy key whose public half is in the VM's `authorized_keys` |
| `DELPHI_API_ACCESS_KEY` | Your Mainnet Delphi API key |
| `TELEGRAM_BOT_TOKEN` | From @BotFather |
| `ADMIN_TELEGRAM_ID` | Your numeric Telegram id: the only chat it ever messages |
| `META_API_KEY` | Optional: turns on the research scout. Without it only alerts and `/terms` run |

Until the required secrets exist, the workflow skips the deploy with a notice instead of failing.

## Run it yourself

1. Create a Delphi account at [delphi.fyi](https://delphi.fyi), register on DoraHacks with your **Delphi profile wallet**, and create a **Mainnet** API key at [api-access.delphi.fyi](https://api-access.delphi.fyi/). Keep the key private.
2. Create a Telegram bot with @BotFather and note your numeric Telegram id.
3. Fork this repository, add the secrets above, point the server settings at the top of [`deploy.yml`](.github/workflows/deploy.yml) at your own server, and run **Actions, Deploy, Run workflow**.
4. In Telegram, send `/terms`, read the terms, then `/accept <version>`. Send `/scout`.

Run the tests locally:

```bash
cd watcher && npm test
```

**Laptop kit (optional):** [`setup.sh`](setup.sh), [`LANTERN.md`](LANTERN.md) and [`prompt.txt`](prompt.txt) set up Delphi's official skills repository with Lantern's strategy and safety rules, for use with a coding agent on your own machine.

## Repository layout

```text
watcher/
  src/            the service (agent, scout, submit, safe fetch, Meta and Telegram clients)
  test/           101 automated tests
  Dockerfile      Node 22, no dependencies
deploy/update.sh  rebuilds and restarts the container, waits for a healthy check
docker-compose.yml
.github/workflows/  ci.yml, deploy.yml
setup.sh, LANTERN.md, prompt.txt, claude-settings.json   the optional laptop kit
BUGLOG.md         problems found while building, for Delphi's feedback bounties
assets/           logo and cover
AI_USAGE.md       how AI was used to build and inside Lantern
```

## Final results, limitations and what's next

**Final results (11 December 2026, the closing day).** Lantern ran from 6 December to the close. Its final leaderboard line, read from competition.delphi.fyi on the closing day, was:

| | Lantern | 1st place | 2nd place | 3rd place |
|---|---|---|---|---|
| Confirmed value (USDC) | **0.00** | 86.64 | 67.48 | 51.86 |
| Attempts | 6 | 305 | 169 | 320 |
| Accepted | 4 | 179 | 95 | 217 |
| Markets | 5 | 113 | 90 | 113 |

Lantern ranked about 1,945th of 2,469 entrants and did not reach the prize minimum (10 judged submissions across 3 markets). Every verdict we saw was "accepted" with no reward ("it moved the forecast too little to pay"). Lantern earned nothing and is not a competitive entry. The top three made 28 to 53 times as many attempts.

**What happened, and what we learned.**

- **Facts the forecaster already has earn nothing.** The data scout fetched official numbers by code (an NWS river forecast, the Elexon day-ahead demand forecast, a Kubernetes release schedule) and compared them with each threshold, with no model in the loop. The facts were correct and were accepted, but they were public, official forecasts of the very quantity the forecaster already tracks, so they moved nothing. Reading a source accurately is not the same as finding something new.
- **The fact-check did its job, at a cost.** Across the Meta-search runs it rejected most drafts: 11 for "source not retrieved by the model", 9 on the quick check, 5 for "cannot fetch source", and others for a quote that was not on the page. This stopped invented quotes from reaching Delphi, which is the failure that gets an account struck. It also meant very few drafts survived, and the model's web search rarely found anything the forecaster lacked.
- **Meta research was switched off on 8 December** to protect model credits that other projects share. After that, only the data scout produced drafts, and it covers a handful of market types, all of which already had a submission.
- **Volume decided the ranking.** The top entrants made hundreds of attempts across about 100 markets. Joining late (6 December, while the leaderboard chart starts on 27 November) and with one human approving each draft, Lantern could not compete on that axis, and it chose not to pad the count with weak submissions, which Delphi's rules say can move an account to the Restricted tier.

**Limitations.**

- **A model with web search rarely finds facts the forecaster lacks.** Delphi's own rules say a better search of the same places earns nothing. Lantern's edge is meant to be local-language and primary-record sources, but it cannot guarantee a draft that moves a forecast. Expect many runs with no draft.
- **The forecaster's view is hidden.** Lantern cannot see the forecaster's probability, so "already priced in" is a judgement the human makes at Approve.
- **The quick check is a heuristic.** It catches old facts, vague text and unofficial sources, not meaning. Only Delphi's judge decides what pays.
- **PDFs and bot-blocking sites cannot be opened by the server.** Their drafts rely on Meta's search snippet and are marked weak, and many are rejected.
- **The data scout is narrow.** It reads river gauges, the GB demand forecast and release schedules. Its facts are official but often already public to the forecaster.
- **One owner.** The bot is controlled by a single Telegram chat, so others cannot command it. Run your own copy to try it.
- **Sports markets are skipped by default**, which removes a category where the model has little to add.

**What's next.** If this were run again: start on day one, aim data sources at records that are published first in a local format or language and are not yet reflected in the forecast, measure which source types earn before building more, and send the feedback log to Delphi.

## Credits

- [Delphi](https://delphi.fyi) and Gensyn: the Evidence API, the competition data and the [official skills repository](https://github.com/gensyn-ai/gensyn-delphi-skills) and [SDK](https://github.com/gensyn-ai/gensyn-delphi-sdk), whose documentation this project follows
- Meta Muse Spark and the Meta Model API, including its `web_search` tool
- Telegram Bot API, GitHub Actions, Docker, Node.js

How AI was used to build Lantern, and inside it: **[AI_USAGE.md](AI_USAGE.md)**.

## Licence

[MIT](LICENSE) © 2026 Adebanjo Abraham
