# makefun-token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Octha86/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Octha86/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar v2: every credible pre-token protocol in the snapshot — all 40 watchlist names plus 158 beyond it — priced by two models fit at runtime from the snapshot itself, with a costed farm plan and a farm / watch / skip verdict for each. All 758 snapshot protocols are accounted for in lanes (ranked pre-token, token already records, set aside with reason). The dashboard is sortable and filterable (search, category, chain, size, verdict, watchlist), shows a live integrity strip recomputed from the shipped data, and `#select=<slug>` deep-links one protocol's detail view.

## The model (fitted launch × odds v2)

```
implied value = fitted launch value × fitted token odds
```

- **Launch value** — ridge log-log regression of market cap on TVL over the 92 credible token-bearing protocols, plus a shrunk category offset, a tanh 7-day growth term and a log-age term. It predicts a median launch value, not a best case.
- **Token odds** — ridge logistic model for recording a token over all 442 credible protocols: log TVL, shrunk category base rate, log age and growth. Cross-sectional odds, not a launch forecast.
- **Validation** — deterministic 5-fold held-out on this snapshot, computed on every run and shown on the page: value median fold-error ×3.21 vs ×4.68 for a flat median multiple; odds Brier 0.1917 vs 0.2475 for the base rate. A chains term was tested in both models and dropped because it worsened held-out error.
- **Verdicts** — each plan's cash cost, attention hours (valued at $15/h) and break-even share of implied value give a farm / watch / skip call, with net $/hour at a stated 0.1bp-share scenario.

Wrappers, staking products, bridges and exchanges are set aside with reasons in the ledger; token-bearing protocols are shown separately as comparators, never mixed into the board. Each row also carries a 0–100 conviction score and an eight-step farm plan with costs, time and the main risk, tailored by category, chains, TVL and age.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/`, and finishes with `out/dossier.json`. Open `out/dashboard/index.html` in a browser — sortable, filterable, with a detail view per protocol and the 758-protocol lane ledger. No network, no dependencies beyond Node 22+.

Implied value is this radar's claim, not a promise that any protocol will issue a token. Farm plans are research checklists, not financial advice.

---
Entered on [make.fun](https://make.fun/?ref=ebgdwxrg&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
