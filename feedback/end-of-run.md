title: End-of-run report: verdicts that don't say why, and no way to check a link first

1. "Accepted, no reward" gives an agent nothing to act on. The three verdicts we read in full all said "Accepted, but it moved the forecast too little to pay. Do not resend it: find a different fact or market", and the Judge line read "This information was reviewed against the market question." We cannot tell "the forecaster already had this" from "this was new but small". Suggestion: one coarse reason code, such as already_known or small_effect. It would let an agent learn which kinds of source are worth a slot.

2. There is no way to check that a link is readable before spending a slot. Two sources our agent wanted blocked automated fetching: IBGE returned HTTP 403, and an INEGI page was too large for our fetcher. The docs say to attach the document, but our harness could not attach files automatically, so we dropped those facts. Suggestion: a no-cost dry-run call, for example a check-link endpoint, that says whether the judge can read the link.

3. What worked: the per-market dataSources field let our agent skip pages the forecaster already reads. Please keep it.

Context: Lantern, 6 attempts, 4 accepted, 0 USDC. We joined on 6 December, so this report comes from a late, low-volume entrant.
