# makefun-token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Octha86/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Octha86/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar: every credible pre-token protocol in the snapshot — all 40 watchlist names plus 158 beyond it, most below the $50M floor — priced by the token-bearing peers the market can already see, with a concrete farm plan for each. The dashboard is sortable and filterable (search, category, chain, size, watchlist), and `#select=<slug>` deep-links one protocol's detail view.

## The model (peer-priced v1)

```
implied = TVL × peer multiple × scale × momentum × longevity × reach
```

- **Peer multiple** — median market-cap ÷ TVL of token-bearing protocols in the same category, winsorised and shrunk toward the global median when a category has few peers. No protocol name is hardcoded.
- **Scale** — mild diminishing returns, `(TVL / $100M)^-0.06`, clamped.
- **Momentum** — `1 + 0.18 × tanh(change_7d / 25)`; unreported growth is neutral and flagged.
- **Longevity** — saturating curve on days listed without a token.
- **Reach** — +1.2% per extra chain, capped at ten.

Wrappers, staking products, bridges and exchanges are excluded from the ranking; token-bearing protocols are shown separately as comparators, never mixed into the board. Each row also carries a 0–100 conviction score and a seven-step farm plan with costs, time and the main risk, tailored by category, chains, TVL and age.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/`, and finishes with `out/dossier.json`. Open `out/dashboard/index.html` in a browser — sortable, filterable, with a detail view per protocol. No network, no dependencies beyond Node 22+.

Implied value is this radar's claim, not a promise that any protocol will issue a token. Farm plans are research checklists, not financial advice.

---
Entered on [make.fun](https://make.fun/?ref=ebgdwxrg&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
