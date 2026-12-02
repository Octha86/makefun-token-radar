// Launch Radar model — "peer-priced, momentum-tilted".
//
// Idea in one line: price a protocol that records no token the way the market already
// prices its token-bearing peers, then tilt for momentum, staying power and reach.
//
//   peer multiple  median mcap/TVL of token-bearing protocols in the same category,
//                  shrunk toward the global median when the category sample is thin,
//                  ratios winsorised so one outlier cannot set the price.
//   scale factor   mild diminishing returns: (TVL / $100M)^-0.06, clamped, so a giant
//                  is worth more in total but a little less per dollar of TVL.
//   momentum       1 + 0.18 * tanh(change_7d / 25): a hot week helps, a vertical week
//                  cannot hijack the ranking; unreported growth is neutral, and flagged.
//   longevity      0.72 + 0.28 * (1 - exp(-age_days / 540)): surviving without a token
//                  is evidence; unknown listing date gets a cautious middle value.
//   reach          +1.2% per extra chain, capped at ten extra chains.
//
//   implied = TVL * peer * scale * momentum * longevity * reach
//
// Every input is a snapshot figure. No protocol name is special-cased anywhere.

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

export const MODEL_VERSION = 'peer-priced v1';

const DAY = 86_400_000;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round = (n: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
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

/**
 * A credible future launch: records no token and is not a wrapper, staking product,
 * bridge or exchange wearing a protocol's clothes, nor a versioned pool of a parent.
 * The same spirit as the watchlist rule, applied below the floor too.
 */
export function isCandidate(p: Protocol): boolean {
  return (
    recordsNoToken(p) &&
    !NOT_A_LAUNCH.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPER_WORD.test(p.name) &&
    !EXCHANGE_HEAD.test(p.name)
  );
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface PeerTable {
  global: number;
  byCategory: Map<string, { multiple: number; peers: number; raw: number }>;
}

/** Category peer multiples from the snapshot's own token-bearing protocols. */
export function peerTable(snapshot: Snapshot): PeerTable {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    // Winsorise: a token locker at 19x TVL is a fact about lockers, not a price for peers.
    const ratio = clamp(p.mcap_usd / p.tvl_usd, 0.005, 3);
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = ratios.get(key) ?? [];
    list.push(ratio);
    ratios.set(key, list);
  }
  all.sort((a, b) => a - b);
  const global = all.length ? median(all) : 0.2;
  const byCategory = new Map<string, { multiple: number; peers: number; raw: number }>();
  for (const [category, list] of ratios) {
    list.sort((a, b) => a - b);
    const raw = median(list);
    // Shrink thin samples toward the global median: 12 phantom peers of prior weight,
    // so a category with a single loud peer cannot price the whole board.
    const shrunk = (list.length * raw + 12 * global) / (list.length + 12);
    byCategory.set(category, { multiple: clamp(shrunk, 0.02, 0.85), peers: list.length, raw });
  }
  return { global, byCategory };
}

export interface Breakdown {
  peer_multiple: number;
  peer_count: number;
  peer_basis: string;
  scale_factor: number;
  momentum_factor: number;
  growth_reported: boolean;
  longevity_factor: number;
  reach_factor: number;
  age_days: number | null;
}

export function price(p: Protocol, asOf: string, peers: PeerTable): { implied: number; parts: Breakdown } {
  const peer = peers.byCategory.get(p.category ?? 'Uncategorised');
  const peerMultiple = peer ? peer.multiple : clamp(peers.global, 0.02, 0.85);
  const scale = clamp((p.tvl_usd / 100_000_000) ** -0.06, 0.55, 1.15);
  const momentum = p.change_7d === null ? 1 : 1 + 0.18 * Math.tanh(p.change_7d / 25);
  const age = ageDays(asOf, p.listed_at);
  const longevity = age === null ? 0.86 : 0.72 + 0.28 * (1 - Math.exp(-age / 540));
  const reach = 1 + 0.012 * Math.min(Math.max(p.chains.length - 1, 0), 10);
  const implied = Math.max(1, Math.round(p.tvl_usd * peerMultiple * scale * momentum * longevity * reach));
  return {
    implied,
    parts: {
      peer_multiple: round(peerMultiple, 4),
      peer_count: peer ? peer.peers : 0,
      peer_basis: peer ? `${peer.peers} token-bearing peer${peer.peers === 1 ? '' : 's'}` : 'global median',
      scale_factor: round(scale, 4),
      momentum_factor: round(momentum, 4),
      growth_reported: p.change_7d !== null,
      longevity_factor: round(longevity, 4),
      reach_factor: round(reach, 4),
      age_days: age,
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

// ---------- farm plans ----------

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

export function farmPlan(p: Protocol, age: number | null, onWatchlist: boolean): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const second = p.chains.find((c) => c !== chain);
  const capital = capitalFor(p.tvl_usd);
  const gas = gasFor(chain);
  const { action, risk } = coreAction(p, capital, chain);
  const hold = age !== null && age < 240 ? 60 : age !== null && age < 540 ? 45 : 30;
  const steps = [
    `Verify before funding: open ${p.name}'s official site from its DefiLlama listing, confirm the ${chain} deployment address there, and check whether it runs a points or season programme today. Cost: nothing. Time: 15 minutes of reading.`,
    `Use a dedicated farming wallet (never your main vault), fund it on ${chain} with $${capital} plus a gas buffer, and keep the seed phrase offline. Cost: ${gas} to set up. Time: 10 minutes.`,
    `${action}. Cost: $${capital} of working capital plus ${gas}. Time: 15-20 minutes to set up.`,
    second
      ? `Repeat a smaller version ($${Math.max(25, Math.round(capital / 4))}) on ${second}, ${p.name}'s second chain, so the wallet reads as a real multi-chain user rather than a one-off. Cost: that amount plus ${gasFor(second)}. Time: 15 minutes.`
      : `Return weekly for one genuine action (top up, swap, vote or claim yield) instead of a single deposit; streaks are what snapshot-based rewards usually measure. Cost: ${gas} per visit. Time: 5-10 minutes a week.`,
    `Hold the core position at least ${hold} days${p.tvl_usd >= 50_000_000 ? ' — at this size, patience beats adding more capital' : ' — below the watchlist floor, early and patient beats large and late'}. Cost: the $${capital} stays deployed; main risk is ${risk}. Time: ${hold} days, checked weekly.`,
    `Log wallet, dates, amounts and transaction hashes in a simple farm sheet, and set a calendar reminder to re-check ${p.name}'s announcements monthly. Cost: nothing. Time: 5 minutes to log, 5 minutes a month.`,
    `Exit only through links the protocol itself publishes, never a claim page sent to you; a real launch never asks you to pay to claim or to type a seed phrase. Cost: ${gas} to withdraw. Time: 10 minutes, plus any unbonding period.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
}

// ---------- board ----------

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
  conviction: number;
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

export function buildBoard(snapshot: Snapshot, peers: PeerTable): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, Protocol>();
  for (const p of snapshot.protocols) if (isCandidate(p)) chosen.set(p.slug, p);
  // The watchlist is the floor: never let a filter drop one of its slugs.
  for (const slug of snapshot.watchlist) {
    const p = snapshot.protocols.find((x) => x.slug === slug);
    if (p) chosen.set(slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const { implied, parts } = price(p, snapshot.as_of, peers);
    return { p, implied, parts };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  return scored.map((s, i) => ({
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
    age_days: s.parts.age_days,
    implied_value_usd: s.implied,
    conviction: conviction(s.p, s.parts.age_days, watch.has(s.p.slug)),
    model: s.parts,
    farm_steps: farmPlan(s.p, s.parts.age_days, watch.has(s.p.slug)),
  }));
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
  return null;
}
