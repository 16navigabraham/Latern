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
