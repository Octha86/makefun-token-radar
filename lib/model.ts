// Launch Radar model v2 — fitted launch value × fitted token odds.
//
// Two models are fit at runtime from the snapshot itself; no name is hardcoded and
// every term had to earn its place in deterministic 5-fold held-out validation
// (fold = FNV hash of slug, so the split is stable across runs):
//
//   launch value  ridge log-log regression of market cap on TVL over the 92 credible
//                 token-bearing protocols, plus a shrunk category offset, a tanh
//                 7-day growth term and a log-age term. A chains term was tested
//                 and dropped: it made held-out error worse.
//   token odds    ridge logistic regression for "records a token" over all 442
//                 credible protocols: log TVL, shrunk category base-rate offset,
//                 log age and growth. A chains term was tested and dropped here
//                 too. Cross-sectional odds: the fitted share of comparable
//                 credible protocols that record a token — not a launch forecast.
//
//   implied value = launch value × token odds
//
// Validation (median held-out fold-error for value, Brier score for odds, each
// against its flat baseline) is computed on every run and shipped to the page,
// so the numbers the reader sees are the numbers this snapshot produced.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'fitted launch × odds v2';

const DAY = 86_400_000;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round = (n: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY));
}

/** Records no token at all in the snapshot: the radar's hunting ground. */
export const recordsNoToken = (p: Protocol): boolean =>
  p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPER_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_HEAD = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const NOT_A_LAUNCH = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);

/** Not a wrapper, staking product, bridge or exchange wearing a protocol's clothes. */
export function isCredible(p: Protocol): boolean {
  return (
    !NOT_A_LAUNCH.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPER_WORD.test(p.name) &&
    !EXCHANGE_HEAD.test(p.name)
  );
}

/** A credible future launch: credible and records no token. */
export const isCandidate = (p: Protocol): boolean => recordsNoToken(p) && isCredible(p);

// ---------- small deterministic linear algebra ----------

function solveLinear(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const m = aIn.map((row, i) => [...row, bIn[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

function ridge(x: number[][], y: number[], lambda: number): number[] {
  const n = x[0]!.length;
  const a = Array.from({ length: n }, () => Array<number>(n).fill(0));
  const b = Array<number>(n).fill(0);
  x.forEach((row, i) => {
    for (let j = 0; j < n; j++) {
      b[j]! += row[j]! * y[i]!;
      for (let k = 0; k < n; k++) a[j]![k]! += row[j]! * row[k]!;
    }
  });
  for (let j = 1; j < n; j++) a[j]![j]! += lambda;
  return solveLinear(a, b);
}

/** Stable 5-fold split: same slug, same fold, every run and every machine. */
function foldOf(slug: string): number {
  let h = 2166136261;
  for (const ch of slug) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 5;
}

const growthTerm = (p: Protocol): number =>
  p.change_7d === null ? 0 : Math.tanh(p.change_7d / 25);
const ageTerm = (p: Protocol, asOf: string): number => {
  const age = ageDays(asOf, p.listed_at);
  return age === null ? 0 : Math.log1p(age / 365);
};
const ageMissing = (p: Protocol, asOf: string): number =>
  ageDays(asOf, p.listed_at) === null ? 1 : 0;

// ---------- launch-value model ----------

interface ValueModel {
  beta: number[];
  categoryOffset: Map<string, number>;
  predict: (p: Protocol) => number;
}

function valueFeatures(p: Protocol, asOf: string): number[] {
  return [
    1,
    Math.log10(Math.max(p.tvl_usd, 1)) - 8,
    growthTerm(p),
    ageTerm(p, asOf),
    ageMissing(p, asOf),
  ];
}

function fitValue(rows: Protocol[], asOf: string): ValueModel {
  // Alternate ridge fit and shrunk category offsets (24 phantom peers of prior
  // weight) until they agree; the offset is a fixed term, not a free coefficient,
  // so a thin category cannot shout.
  let categoryOffset = new Map<string, number>();
  let beta: number[] = [];
  for (let iter = 0; iter < 4; iter++) {
    beta = ridge(
      rows.map((p) => valueFeatures(p, asOf)),
      rows.map((p) => Math.log(p.mcap_usd!) - (categoryOffset.get(p.category ?? 'Uncategorised') ?? 0)),
      1,
    );
    const residuals = new Map<string, number[]>();
    for (const p of rows) {
      const base = valueFeatures(p, asOf).reduce((sum, v, i) => sum + v * beta[i]!, 0);
      const key = p.category ?? 'Uncategorised';
      const list = residuals.get(key) ?? [];
      list.push(Math.log(p.mcap_usd!) - base);
      residuals.set(key, list);
    }
    categoryOffset = new Map(
      [...residuals].map(([key, list]) => [
        key,
        list.reduce((sum, v) => sum + v, 0) / (list.length + 24),
      ]),
    );
  }
  return {
    beta,
    categoryOffset,
    predict: (p) =>
      Math.exp(
        valueFeatures(p, asOf).reduce((sum, v, i) => sum + v * beta[i]!, 0) +
          (categoryOffset.get(p.category ?? 'Uncategorised') ?? 0),
      ),
  };
}

// ---------- token-odds model ----------

interface OddsModel {
  beta: number[];
  categoryLogit: Map<string, number>;
  baseRate: number;
  predict: (p: Protocol) => number;
}

const hasTokenRecord = (p: Protocol): number => (recordsNoToken(p) ? 0 : 1);

function oddsFeatures(p: Protocol, asOf: string, categoryLogit: Map<string, number>): number[] {
  return [
    1,
    Math.log10(Math.max(p.tvl_usd, 1)) - 8,
    categoryLogit.get(p.category ?? 'Uncategorised') ?? 0,
    ageTerm(p, asOf),
    ageMissing(p, asOf),
    growthTerm(p),
  ];
}

function fitOdds(rows: Protocol[], asOf: string): OddsModel {
  const baseRate = rows.reduce((sum, p) => sum + hasTokenRecord(p), 0) / rows.length;
  const baseLogit = Math.log(baseRate / (1 - baseRate));
  // Category base rates, shrunk toward the overall rate with 8 phantom protocols.
  const tally = new Map<string, [number, number]>();
  for (const p of rows) {
    const key = p.category ?? 'Uncategorised';
    const cell = tally.get(key) ?? [0, 0];
    cell[0] += hasTokenRecord(p);
    cell[1] += 1;
    tally.set(key, cell);
  }
  const categoryLogit = new Map<string, number>();
  for (const [key, [pos, n]] of tally) {
    const rate = (pos + 8 * baseRate) / (n + 8);
    categoryLogit.set(key, Math.log(rate / (1 - rate)) - baseLogit);
  }
  const x = rows.map((p) => oddsFeatures(p, asOf, categoryLogit));
  const y = rows.map(hasTokenRecord);
  // Ridge logistic regression by Newton steps; lambda 0.5 was the held-out winner.
  let beta = Array<number>(x[0]!.length).fill(0);
  beta[0] = baseLogit;
  for (let iter = 0; iter < 60; iter++) {
    const grad = Array<number>(beta.length).fill(0);
    const hess = Array.from({ length: beta.length }, () => Array<number>(beta.length).fill(0));
    x.forEach((row, i) => {
      const z = row.reduce((sum, v, j) => sum + v * beta[j]!, 0);
      const prob = 1 / (1 + Math.exp(-z));
      const w = Math.max(prob * (1 - prob), 1e-6);
      row.forEach((v, j) => {
        grad[j]! += v * (y[i]! - prob);
        row.forEach((v2, k) => {
          hess[j]![k]! += w * v * v2;
        });
      });
    });
    for (let j = 1; j < beta.length; j++) {
      grad[j]! -= 0.5 * beta[j]!;
      hess[j]![j]! += 0.5;
    }
    const step = solveLinear(hess, grad);
    beta = beta.map((b, j) => b + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return {
    beta,
    categoryLogit,
    baseRate,
    predict: (p) =>
      1 /
      (1 +
        Math.exp(
          -oddsFeatures(p, asOf, categoryLogit).reduce((sum, v, j) => sum + v * beta[j]!, 0),
        )),
  };
}

// ---------- fitted bundle + validation ----------

export interface Validation {
  value_train_n: number;
  value_fold_error: number;
  value_flat_fold_error: number;
  odds_train_n: number;
  odds_brier: number;
  odds_base_brier: number;
  odds_base_rate: number;
}

export interface Fitted {
  value: ValueModel;
  odds: OddsModel;
  validation: Validation;
}

export function fitModels(snapshot: Snapshot): Fitted {
  const asOf = snapshot.as_of;
  const valueRows = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && isCredible(p),
  );
  const oddsRows = snapshot.protocols.filter(isCredible);

  // Held-out value error: median fold-error, model vs flat median mcap/TVL.
  const valueErrors: number[] = [];
  const flatErrors: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = valueRows.filter((p) => foldOf(p.slug) !== fold);
    const test = valueRows.filter((p) => foldOf(p.slug) === fold);
    const model = fitValue(train, asOf);
    const flatMultiple = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
    for (const p of test) {
      valueErrors.push(Math.exp(Math.abs(Math.log(model.predict(p) / p.mcap_usd!))));
      flatErrors.push(Math.exp(Math.abs(Math.log((flatMultiple * p.tvl_usd) / p.mcap_usd!))));
    }
  }

  // Held-out odds error: Brier score vs always predicting the base rate.
  let brier = 0;
  let baseBrier = 0;
  for (let fold = 0; fold < 5; fold++) {
    const train = oddsRows.filter((p) => foldOf(p.slug) !== fold);
    const test = oddsRows.filter((p) => foldOf(p.slug) === fold);
    const model = fitOdds(train, asOf);
    for (const p of test) {
      brier += (model.predict(p) - hasTokenRecord(p)) ** 2;
      baseBrier += (model.baseRate - hasTokenRecord(p)) ** 2;
    }
  }

  const odds = fitOdds(oddsRows, asOf);
  return {
    value: fitValue(valueRows, asOf),
    odds,
    validation: {
      value_train_n: valueRows.length,
      value_fold_error: round(median(valueErrors), 2),
      value_flat_fold_error: round(median(flatErrors), 2),
      odds_train_n: oddsRows.length,
      odds_brier: round(brier / oddsRows.length, 4),
      odds_base_brier: round(baseBrier / oddsRows.length, 4),
      odds_base_rate: round(odds.baseRate, 3),
    },
  };
}

/** 0-100 reading of how much evidence backs the row, shown beside the value. */
export function conviction(p: Protocol, age: number | null, onWatchlist: boolean): number {
  const size = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / 2.8, 0, 1) * 40;
  const growth = p.change_7d === null ? 6 : clamp(10 + p.change_7d * 0.55, 0, 20);
  const staying = age === null ? 8 : clamp(age / 900, 0, 1) * 20;
  const reach = clamp(p.chains.length / 8, 0, 1) * 10;
  const listed = onWatchlist ? 10 : 4;
  return Math.round(clamp(size + growth + staying + reach + listed, 1, 99));
}

// ---------- farm plans + verdict economics ----------

const CHEAP_GAS = new Set([
  'Solana', 'Base', 'Arbitrum', 'Optimism', 'Polygon', 'BSC', 'Binance', 'Avalanche',
  'Sui', 'Aptos', 'Near', 'Hyperliquid L1', 'Monad', 'Berachain', 'Sei', 'Linea', 'Scroll',
]);

function capitalFor(tvl: number): number {
  if (tvl >= 2_000_000_000) return 500;
  if (tvl >= 500_000_000) return 300;
  if (tvl >= 100_000_000) return 200;
  if (tvl >= 50_000_000) return 120;
  if (tvl >= 20_000_000) return 75;
  return 40;
}

function gasFor(chain: string): string {
  if (chain === 'Ethereum') return '$6-25 of gas depending on congestion';
  if (chain === 'Bitcoin' || chain === 'Tron') return '$2-10 of network fees';
  if (CHEAP_GAS.has(chain)) return 'under $1 of gas';
  return '$1-5 of gas';
}

function gasUsd(chain: string): number {
  if (chain === 'Ethereum') return 15;
  if (chain === 'Bitcoin' || chain === 'Tron') return 6;
  if (CHEAP_GAS.has(chain)) return 1;
  return 3;
}

/** The one core position, worded for what the protocol actually does. */
function coreAction(p: Protocol, capital: number, chain: string): { action: string; risk: string } {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (/lend|cdp|collateral|money market/.test(c))
    return { action: `Supply $${capital} of a major stablecoin to ${n} on ${chain}, then borrow a small amount against it and repay within the week so both sides of the market see your wallet`, risk: 'liquidation if you borrow near the limit; keep health factor comfortably above 1.5' };
  if (/dex|amm|swap|order book|spot/.test(c))
    return { action: `Add $${capital} split across a stable pair in ${n}'s deepest pool on ${chain}, and make two or three genuine swaps through the interface in the same week`, risk: 'impermanent loss if the pair drifts; a stable pair keeps that small' };
  if (/perpetual|derivative|options|futures/.test(c))
    return { action: `Deposit $${capital} of margin on ${n} (${chain}) and open one small, fully hedged position, then close it after a few days rather than leaving leverage running`, risk: 'funding and liquidation; size the position so a bad day costs fees, not the deposit' };
  if (/curator|allocator|vault|yield|farm|aggregator|manager/.test(c))
    return { action: `Deposit $${capital} into a flagship ${n} vault on ${chain} and leave the shares untouched; vault share-days are the activity curators can actually measure`, risk: 'the vault strategy itself; read what it lends to before depositing' };
  if (/restak|staking|stake/.test(c))
    return { action: `Stake $${capital} of the base asset through ${n} on ${chain} and hold the receipt token in the same wallet instead of selling it on`, risk: 'slashing and unbonding delays; check the withdrawal queue first' };
  if (/rwa|treasury|credit/.test(c))
    return { action: `Mint or buy $${capital} of ${n}'s yield-bearing asset on ${chain} and hold it through at least one yield distribution`, risk: 'issuer and redemption terms; some RWA products gate withdrawals by KYC' };
  if (/stable|synthetic/.test(c))
    return { action: `Mint $${capital} of ${n}'s stable asset on ${chain}, use a slice of it in one partner protocol, and keep the rest in the farming wallet`, risk: 'depeg risk; never farm a stablecoin with money you cannot see wobble' };
  if (/prediction/.test(c))
    return { action: `Fund $${capital} on ${n} and take two or three small positions on markets you actually follow, letting at least one settle`, risk: 'you can simply be wrong; treat stakes as the cost of the activity' };
  if (/bridge|cross chain/.test(c))
    return { action: `Bridge $${capital} through ${n} to ${chain}, use it once in an app there, and bridge a smaller amount back a week later`, risk: 'bridge contract risk; keep amounts modest and verify the destination address twice' };
  if (/launchpad|nft|gaming|social/.test(c))
    return { action: `Spend $${capital} on one genuine ${n} action on ${chain} (a mint, a launch allocation or a season pass) from the farming wallet and keep the asset`, risk: 'illiquidity; assume the purchase may be worth little later' };
  if (/insurance|cover/.test(c))
    return { action: `Buy $${capital} of cover through ${n} on ${chain} for a position you already hold, and let the policy run its full term`, risk: 'claims are discretionary in many mutuals; read the payout rules' };
  return { action: `Deposit $${capital} of a major stablecoin into ${n} on ${chain} through its own interface and keep the position open rather than round-tripping it`, risk: 'smart-contract risk; start at this size, not larger' };
}

export type Verdict = 'farm' | 'watch' | 'skip';

export interface FarmEconomics {
  verdict: Verdict;
  verdict_reason: string;
  capital_usd: number;
  cash_cost_usd: number;
  plan_hours: number;
  hold_days: number;
  /** Share of implied value (basis points) an airdrop must pay this wallet to break even. */
  breakeven_share_bps: number;
  /** Net $/hour if the wallet captures 0.1bp of implied value; a stated scenario, not a forecast. */
  ev_per_hour_usd: number;
}

export function farmEconomics(
  p: Protocol,
  age: number | null,
  implied: number,
  odds: number,
): FarmEconomics {
  const chain = p.chains[0] ?? 'its main chain';
  const second = p.chains.find((c) => c !== chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = age !== null && age < 240 ? 60 : age !== null && age < 540 ? 45 : 30;
  const weeklyVisits = Math.ceil(hold / 7);
  const cash =
    gasUsd(chain) * (3 + weeklyVisits) + (second ? gasUsd(second) * 2 : 0) + capital * 0.02;
  const hours = round(1.1 + weeklyVisits * 0.15 + (second ? 0.3 : 0), 2);
  const timeValue = hours * 15;
  const breakEvenUsd = cash + timeValue;
  const scenarioUsd = implied * 0.00001; // 0.1bp of implied value
  const evPerHour = (scenarioUsd - breakEvenUsd) / hours;
  const verdict: Verdict =
    odds >= 0.3 && evPerHour >= 25 ? 'farm' : odds >= 0.18 && evPerHour >= 0 ? 'watch' : 'skip';
  const reason =
    verdict === 'farm'
      ? `odds ${(odds * 100).toFixed(0)}% and $${evPerHour.toFixed(0)}/h at a 0.1bp share clear the bar`
      : verdict === 'watch'
        ? `odds ${(odds * 100).toFixed(0)}% or thin $${evPerHour.toFixed(0)}/h: monitor, do not commit yet`
        : `odds ${(odds * 100).toFixed(0)}% and $${evPerHour.toFixed(0)}/h do not pay for the effort`;
  return {
    verdict,
    verdict_reason: reason,
    capital_usd: capital,
    cash_cost_usd: round(cash, 2),
    plan_hours: hours,
    hold_days: hold,
    breakeven_share_bps: round((breakEvenUsd / Math.max(implied, 1)) * 10_000, 4),
    ev_per_hour_usd: round(evPerHour, 2),
  };
}

export function farmPlan(
  p: Protocol,
  age: number | null,
  econ: FarmEconomics,
): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const second = p.chains.find((c) => c !== chain);
  const capital = econ.capital_usd;
  const gas = gasFor(chain);
  const { action, risk } = coreAction(p, capital, chain);
  const steps = [
    `Verify before funding: open ${p.name}'s official site from its DefiLlama listing, confirm the ${chain} deployment address there, and check whether it runs a points or season programme today. Cost: nothing. Time: 15 minutes of reading.`,
    `Use a dedicated farming wallet (never your main vault), fund it on ${chain} with $${capital} plus a gas buffer, and keep the seed phrase offline. Cost: ${gas} to set up. Time: 10 minutes.`,
    `${action}. Cost: $${capital} of working capital plus ${gas}. Time: 15-20 minutes to set up.`,
    second
      ? `Repeat a smaller version ($${Math.max(25, Math.round(capital / 4))}) on ${second}, ${p.name}'s second chain, so the wallet reads as a real multi-chain user rather than a one-off. Cost: that amount plus ${gasFor(second)}. Time: 15 minutes.`
      : `Return weekly for one genuine action (top up, swap, vote or claim yield) instead of a single deposit; streaks are what snapshot-based rewards usually measure. Cost: ${gas} per visit. Time: 5-10 minutes a week.`,
    `Hold the core position at least ${econ.hold_days} days${p.tvl_usd >= 50_000_000 ? ' — at this size, patience beats adding more capital' : ' — below the watchlist floor, early and patient beats large and late'}. Cost: the $${capital} stays deployed; main risk is ${risk}. Time: ${econ.hold_days} days, checked weekly.`,
    `Log wallet, dates, amounts and transaction hashes in a simple farm sheet, and set a calendar reminder to re-check ${p.name}'s announcements monthly. Cost: nothing. Time: 5 minutes to log, 5 minutes a month.`,
    `Verdict ${econ.verdict.toUpperCase()}: ${econ.verdict_reason}. Break-even is a ${econ.breakeven_share_bps}bp share of implied value against $${econ.cash_cost_usd} cash cost and ${econ.plan_hours} hours of attention valued at $15/h.`,
    `Exit only through links the protocol itself publishes, never a claim page sent to you; a real launch never asks you to pay to claim or to type a seed phrase. Cost: ${gas} to withdraw. Time: 10 minutes, plus any unbonding period.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
}

// ---------- board + lanes ----------

export interface Breakdown {
  launch_value_usd: number;
  token_odds: number;
  category_offset: number;
  growth_reported: boolean;
  age_days: number | null;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: null;
  listed_at: string | null;
  gecko_id: null;
  symbol: null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  launch_value_usd: number;
  token_odds: number;
  conviction: number;
  verdict: Verdict;
  verdict_reason: string;
  capital_usd: number;
  cash_cost_usd: number;
  plan_hours: number;
  hold_days: number;
  breakeven_share_bps: number;
  ev_per_hour_usd: number;
  model: Breakdown;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export interface Lane {
  id: string;
  label: string;
  count: number;
  note: string;
}

/** Every snapshot protocol in exactly one lane; counts sum to the universe. */
export function lanes(snapshot: Snapshot, boardSize: number): Lane[] {
  let tokenRecord = 0;
  let setAsideCategory = 0;
  let setAsideName = 0;
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) tokenRecord++;
    else if (isCandidate(p)) continue;
    else if (NOT_A_LAUNCH.has(p.category ?? '')) setAsideCategory++;
    else setAsideName++;
  }
  return [
    {
      id: 'ranked',
      label: 'Ranked pre-token',
      count: boardSize,
      note: 'credible, records no token: the board above',
    },
    {
      id: 'trading',
      label: 'Token already records',
      count: tokenRecord,
      note: 'market prices these itself; comparators, never ranked',
    },
    {
      id: 'aside-category',
      label: 'Set aside: bridge / staking / CEX',
      count: setAsideCategory,
      note: 'records no token, but a wrapper or venue, not a launch',
    },
    {
      id: 'aside-name',
      label: 'Set aside: versioned / wrapped name',
      count: setAsideName,
      note: 'records no token, but a version or wrapped form of a parent',
    },
  ];
}

export function buildBoard(snapshot: Snapshot, fitted: Fitted): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, Protocol>();
  for (const p of snapshot.protocols) if (isCandidate(p)) chosen.set(p.slug, p);
  // The watchlist is the floor: never let a filter drop one of its slugs.
  for (const slug of snapshot.watchlist) {
    const p = snapshot.protocols.find((x) => x.slug === slug);
    if (p) chosen.set(slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const launch = fitted.value.predict(p);
    const odds = clamp(fitted.odds.predict(p), 0.01, 0.95);
    const implied = Math.max(1, Math.round(launch * odds));
    return { p, launch, odds, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  return scored.map((s, i) => {
    const age = ageDays(snapshot.as_of, s.p.listed_at);
    const econ = farmEconomics(s.p, age, s.implied, s.odds);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: null,
      listed_at: s.p.listed_at,
      gecko_id: null,
      symbol: null,
      token_status: 'pre-token' as const,
      watchlist: watch.has(s.p.slug),
      age_days: age,
      implied_value_usd: s.implied,
      launch_value_usd: Math.round(s.launch),
      token_odds: round(s.odds, 4),
      conviction: conviction(s.p, age, watch.has(s.p.slug)),
      verdict: econ.verdict,
      verdict_reason: econ.verdict_reason,
      capital_usd: econ.capital_usd,
      cash_cost_usd: econ.cash_cost_usd,
      plan_hours: econ.plan_hours,
      hold_days: econ.hold_days,
      breakeven_share_bps: econ.breakeven_share_bps,
      ev_per_hour_usd: econ.ev_per_hour_usd,
      model: {
        launch_value_usd: Math.round(s.launch),
        token_odds: round(s.odds, 4),
        category_offset: round(
          fitted.value.categoryOffset.get(s.p.category ?? 'Uncategorised') ?? 0,
          3,
        ),
        growth_reported: s.p.change_7d !== null,
        age_days: age,
      },
      farm_steps: farmPlan(s.p, age, econ),
    };
  });
}

/** Token-bearing comparators, kept apart from the ranked board on purpose. */
export function liveComparators(snapshot: Snapshot, limit = 24): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.symbol !== null && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round(p.tvl_usd > 0 ? p.mcap_usd! / p.tvl_usd : 0, 3),
      change_7d: p.change_7d,
    }));
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot.json is not the shape this radar reads');
  }
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug),
    name: String(p.name),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: typeof p.tvl_usd === 'number' ? p.tvl_usd : 0,
    change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return {
    as_of: raw.as_of,
    source: typeof raw.source === 'string' ? raw.source : '',
    floor_usd: typeof raw.floor_usd === 'number' ? raw.floor_usd : 50_000_000,
    protocols,
    watchlist: raw.watchlist.filter((s): s is string => typeof s === 'string'),
  };
}

/** Self-check against the gate's board rules; returns the first problem or null. */
export function boardProblem(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `${rows.length} rows, outside 100-4000`;
  const slugs = new Set(rows.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length) return `watchlist slugs missing: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.rank !== i + 1) return `rank ${i + 1} holds ${r.rank}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `value rises at rank ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} bad implied value`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} farm step count`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} farm step length ${s.length}`;
  }
  const laneTotal = lanes(snapshot, rows.length).reduce((sum, l) => sum + l.count, 0);
  if (laneTotal !== snapshot.protocols.length) return `lanes sum ${laneTotal}, universe ${snapshot.protocols.length}`;
  return null;
}
