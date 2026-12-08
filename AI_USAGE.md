# AI usage

Lantern uses AI in two places: to **build** it, and **inside** the product. This page describes both, including what was left to people.

## AI in the product

Lantern is an AI agent, but the AI is deliberately **not trusted**:

- **Research.** Meta's Muse Spark (Responses API with the built-in `web_search` tool) is given a market's question, its resolution criteria and the sources the forecaster already reads. It must answer with one JSON object: a dated fact, the source URL and the exact quoted sentence ([`watcher/src/meta.js`](watcher/src/meta.js), [`watcher/src/scout.js`](watcher/src/scout.js)). The prompt tells it never to invent a fact, date, number or URL, and to say so when it finds nothing.
- **The model only proposes.** Its output is checked by plain code before a human sees it: the model must have retrieved the page, the server fetches the page itself and confirms the quoted sentence is on it, the date is valid, the source is not a page the forecaster already reads, and it is not a repeat or the opposite side of an earlier submission.
- **A human decides.** Every draft arrives in Telegram with a plain checklist and Approve and Skip buttons. Nothing is submitted without a tap, and the terms are accepted only when the owner types the exact version.
- **Code decides the rest.** After Approve, plain code re-checks the terms, the slots, the hourly limit, the tier and the three-per-market cap before the one submission is sent.

So a wrong or invented answer from the model can at worst produce a draft that is thrown away, or one the owner skips.

## AI in building Lantern

Lantern was built **AI-native**: Adebanjo Abraham led the project as product owner, and worked with **Claude Code** (Anthropic's coding agent) as the engineering pair, in a cloud development environment connected to the repository.

### The workflow

1. **Decide:** the author chose to enter the competition, chose to deploy to their own server, and made the product calls: nothing is submitted without a human approval, and the agent never trades.
2. **Research:** the AI read Delphi's documentation: the Evidence API reference, the SDK, the official skills repository and the competition rules, and Meta's search-grounding documentation (pasted by the author).
3. **Propose and build:** the AI proposed designs and implemented the ones the author approved, in small commits, with tests written alongside the code.
4. **Verify:** every change ran the full test suite before it was pushed, and CI runs it again on GitHub.
5. **Review and steer:** the author reviewed real results, such as drafts and verdicts, and redirected the work when something did not fit. Several features exist because of what the first live runs showed.

### Who did what

| Area | Author | AI pair |
|---|---|---|
| Idea and product | Chose the competition and the human-approval design; decided the agent must never trade or hold a private key | Proposed options and trade-offs |
| Accounts and keys | Created the Delphi account, registered on DoraHacks, created the API key, accepted Delphi's terms, created the Telegram bot, set the repository secrets | Explained each step and the safe way to handle secrets |
| Code and tests | Reviewed and directed | Wrote the watcher, scout, fact-check, safe fetcher, submit gate, Telegram workflow, Docker and CI/CD; 101 automated tests |
| Operations | Set up server access, ran the deploys, runs the bot day to day | Wrote the deploy pipeline and server scripts |
| Reviewing drafts | Reads each draft and taps Approve or Skip | Added a plain-language quick check and suggestion to help |
| Design and docs | Chose the name | Made the logo and cover with a script, and wrote the README and this file |

**Secrets:** the Meta key, the Telegram token and the deploy key were entered by the author directly into GitHub. One Delphi API key was pasted into the AI chat by mistake early on; it was **rotated immediately** and every key since went straight into GitHub.

### How the work was checked

- Code changes ran the full test suite before they were pushed. Tests caught real flaws in the AI's own first drafts of the quick check: a date was being counted as "a number", and a date in a market question was being treated as a threshold. Both were fixed.
- Behaviour was checked against the live service: the first real run showed that a refused Approve removed the draft's buttons in Telegram, and that the first prompt ignored the market's resolution criteria. Both were fixed the same day.
- Safety rules have their own tests: links to private addresses are refused, a made-up quote is rejected, a double tap submits once, and a message from anyone but the owner is ignored.

## Tools

| Tool | Role |
|---|---|
| Claude Code (Anthropic) | AI engineering pair: research, design, code, tests, deployment |
| Meta Muse Spark API (at runtime) | Research with web search, producing one candidate fact per run |
| No model (data scout) | For live official-data markets, plain code fetches the figures and writes the note, so the AI cannot invent them |
| Pillow (Python) | Generating the logo and the cover image from a script |
| GitHub Actions, Docker, Node.js | CI, deployment and runtime |
