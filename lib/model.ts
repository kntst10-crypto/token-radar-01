// Launch Radar model: one sealed DefiLlama snapshot in, one accounted-for board out.
//
// Every protocol in the snapshot lands in exactly one of three lanes, and the dashboard shows the
// counts so the accounting can be checked against the snapshot itself:
//   board      — records no token and is not a wrapped, staked, bridged or exchange product of one
//                that trades: ranked here by a fitted launch value.
//   derivative — records no token, but is a product of a token that already trades (a liquid staking
//                token, a bridge, a CEX listing page, a versioned pool): set aside, with its reason.
//   live       — already records a token: never ranked by the model; the largest are shown at the
//                market's own values, and the ones with a market cap are the model's comparables.
//
// The value model is fitted on the snapshot's own traded tokens, never on names. A term earns its
// place only by improving two held-out tests (leave-one-out and a walk-forward split by listing
// date); the test table is part of the output, so a reader can see what was kept, what was dropped
// and by how much. Nothing in this file reads the clock or a random source: two runs of the same
// snapshot write the same bytes.

/** One protocol record: exactly the ten fields the sealed snapshot carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot cannot be scored at all. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** Whole days from the day DefiLlama began tracking a protocol to the snapshot's day; null if unknown. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** True when the record carries a token: a market cap, a CoinGecko id or a symbol. */
export function hasTokenRecord(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

const DERIVATIVE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Why a tokenless protocol is a product of a token that already trades, or null when it is a
 * candidate launch of its own. Mirrors the watchlist's own exclusions, applied to every protocol,
 * not just the ones above the floor.
 */
export function derivativeReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return `category: ${p.category}`;
  if (VERSIONED_NAME.test(p.name)) return 'versioned name';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked name';
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return 'exchange product';
  }
  return null;
}

export type Lane = 'board' | 'derivative' | 'live';

/** The one lane a protocol belongs to. */
export function laneOf(p: SnapshotProtocol): Lane {
  if (hasTokenRecord(p)) return 'live';
  return derivativeReason(p) === null ? 'board' : 'derivative';
}

// ---------------------------------------------------------------------------
// The fitted value model
// ---------------------------------------------------------------------------

/** A traded protocol the model may learn from: a real market cap and a real TVL. */
interface Comp {
  p: SnapshotProtocol;
  logTvl: number;
  logMcap: number;
  growth: number; // change_7d clamped, 0 when unreported
  ageYears: number | null;
}

const GROWTH_FLOOR = -30;
const GROWTH_CAP = 50;
const AGE_CAP_YEARS = 5;
const CATEGORY_MIN_COMPS = 4;
const CATEGORY_SHRINK = 8;

function clampGrowth(change: number | null): number {
  if (change === null || !Number.isFinite(change)) return 0;
  return Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, change));
}

function toComp(p: SnapshotProtocol, asOf: string): Comp | null {
  if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) return null;
  const age = ageDays(asOf, p.listed_at);
  return {
    p,
    logTvl: Math.log(p.tvl_usd),
    logMcap: Math.log(p.mcap_usd),
    growth: clampGrowth(p.change_7d),
    ageYears: age === null ? null : Math.min(age, AGE_CAP_YEARS * 365) / 365,
  };
}

/** Ordinary least squares y ~ x; null when x has no spread. */
function ols(xs: number[], ys: number[]): { a: number; b: number } | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - mx) * (xs[i]! - mx);
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  if (sxx <= 0) return null;
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The model terms a fit may use, in the order they are offered to the admission tests. */
export type ModelTerm = 'category' | 'growth' | 'age';

/** A fitted model: a size curve plus whichever extra terms passed both held-out tests. */
export interface FittedModel {
  intercept: number;
  slope: number;
  categoryOffsets: Map<string, number>;
  growthCoef: number;
  ageCoef: number;
  terms: ModelTerm[];
  medianAgeYears: number;
}

/**
 * Fit the pipeline on a training set of comparables: the size curve first, then each admitted term
 * on the residuals of the ones before it. Category offsets are medians shrunk toward zero, so a
 * category with four comparables moves a value far less than one with forty.
 */
function fitPipeline(train: Comp[], terms: ModelTerm[]): FittedModel | null {
  const base = ols(
    train.map((c) => c.logTvl),
    train.map((c) => c.logMcap),
  );
  if (base === null) return null;
  const model: FittedModel = {
    intercept: base.a,
    slope: base.b,
    categoryOffsets: new Map(),
    growthCoef: 0,
    ageCoef: 0,
    terms: [...terms],
    medianAgeYears: median(train.map((c) => c.ageYears).filter((v): v is number => v !== null)),
  };
  let residuals = train.map((c) => c.logMcap - (model.intercept + model.slope * c.logTvl));
  if (terms.includes('category')) {
    const byCategory = new Map<string, number[]>();
    train.forEach((c, i) => {
      const key = c.p.category ?? '(none)';
      const list = byCategory.get(key) ?? [];
      list.push(residuals[i]!);
      byCategory.set(key, list);
    });
    for (const [key, list] of byCategory) {
      if (list.length >= CATEGORY_MIN_COMPS) {
        model.categoryOffsets.set(key, median(list) * (list.length / (list.length + CATEGORY_SHRINK)));
      }
    }
    residuals = train.map((c, i) => residuals[i]! - (model.categoryOffsets.get(c.p.category ?? '(none)') ?? 0));
  }
  if (terms.includes('growth')) {
    const fit = ols(
      train.map((c) => c.growth),
      residuals,
    );
    if (fit !== null) {
      model.growthCoef = fit.b;
      residuals = train.map((c, i) => residuals[i]! - model.growthCoef * c.growth);
    }
  }
  if (terms.includes('age')) {
    const known = train.map((c, i) => ({ c, r: residuals[i]! })).filter((x) => x.c.ageYears !== null);
    const fit = ols(
      known.map((x) => x.c.ageYears!),
      known.map((x) => x.r),
    );
    if (fit !== null) model.ageCoef = fit.b;
  }
  return model;
}

/** The fitted log value of one protocol, and the parts it is made of. */
export function predictLog(model: FittedModel, p: SnapshotProtocol, asOf: string): { logValue: number; sizeLog: number; categoryMult: number; growthMult: number; ageMult: number } {
  const sizeLog = model.intercept + model.slope * Math.log(Math.max(1, p.tvl_usd));
  const categoryOffset = model.categoryOffsets.get(p.category ?? '(none)') ?? 0;
  const growthEffect = model.growthCoef * clampGrowth(p.change_7d);
  const age = ageDays(asOf, p.listed_at);
  const ageYears = age === null ? model.medianAgeYears : Math.min(age, AGE_CAP_YEARS * 365) / 365;
  const ageEffect = model.ageCoef * ageYears;
  return {
    logValue: sizeLog + categoryOffset + growthEffect + ageEffect,
    sizeLog,
    categoryMult: Math.exp(categoryOffset),
    growthMult: Math.exp(growthEffect),
    ageMult: Math.exp(ageEffect),
  };
}

/** Median absolute log error of a fitted model on held-out comparables, as a times-factor. */
function medianXError(model: FittedModel, heldOut: Comp[], asOf: string): number {
  const errors = heldOut.map((c) => Math.abs(c.logMcap - predictLog(model, c.p, asOf).logValue));
  return Math.exp(median(errors));
}

/** Leave-one-out median x-error of a term set, refitting the whole pipeline for every fold. */
function looXError(comps: Comp[], terms: ModelTerm[], asOf: string): number {
  const errors: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const model = fitPipeline(train, terms);
    if (model === null) continue;
    errors.push(Math.abs(comps[i]!.logMcap - predictLog(model, comps[i]!.p, asOf).logValue));
  }
  return Math.exp(median(errors));
}

/**
 * Walk-forward median x-error: fit on the older half of the comparables (by the day DefiLlama began
 * tracking them), score the newer half. Comparables with no listing day sit this test out.
 */
function walkForwardXError(comps: Comp[], terms: ModelTerm[], asOf: string): number | null {
  const dated = comps.filter((c) => c.p.listed_at !== null);
  if (dated.length < 12) return null;
  const sorted = [...dated].sort((x, y) => (x.p.listed_at! < y.p.listed_at! ? -1 : x.p.listed_at! > y.p.listed_at! ? 1 : x.p.slug < y.p.slug ? -1 : 1));
  const half = Math.floor(sorted.length / 2);
  const model = fitPipeline(sorted.slice(0, half), terms);
  if (model === null) return null;
  return medianXError(model, sorted.slice(half), asOf);
}

/** One row of the term-admission table the dashboard prints. */
export interface TermTest {
  term: ModelTerm;
  loo_before: number;
  loo_after: number;
  wf_before: number | null;
  wf_after: number | null;
  kept: boolean;
}

/** The fitted model plus everything a reader needs to check it. */
export interface ModelReport {
  model: FittedModel;
  comps: number;
  compsExcludedZeroMcap: number;
  baseLoo: number;
  baseWf: number | null;
  finalLoo: number;
  finalWf: number | null;
  tests: TermTest[];
  bandLow: number; // multiplier for the low end of a row's range (the band's 25th percentile)
  bandHigh: number; // multiplier for the high end (the 75th percentile)
}

/**
 * Fit the value model on the snapshot's traded tokens, admitting each extra term only when it
 * improves both held-out tests. The reported band is the central 80% of the final model's
 * leave-one-out residuals, so a row's range is the model's own measured spread, not a guess.
 */
export function fitValueModel(snapshot: Snapshot): ModelReport {
  const asOf = snapshot.as_of;
  const live = snapshot.protocols.filter(hasTokenRecord);
  const zeroMcap = live.filter((p) => p.mcap_usd !== null && p.mcap_usd <= 0).length;
  const comps = live.map((p) => toComp(p, asOf)).filter((c): c is Comp => c !== null);
  if (comps.length < 12) throw new SnapshotError(`only ${comps.length} usable comparables: the model cannot be fitted`);

  const kept: ModelTerm[] = [];
  const tests: TermTest[] = [];
  let loo = looXError(comps, kept, asOf);
  let wf = walkForwardXError(comps, kept, asOf);
  const baseLoo = loo;
  const baseWf = wf;
  for (const term of ['category', 'growth', 'age'] as ModelTerm[]) {
    const trial = [...kept, term];
    const trialLoo = looXError(comps, trial, asOf);
    const trialWf = walkForwardXError(comps, trial, asOf);
    const improves = trialLoo < loo && (trialWf === null || wf === null || trialWf < wf);
    tests.push({ term, loo_before: loo, loo_after: trialLoo, wf_before: wf, wf_after: trialWf, kept: improves });
    if (improves) {
      kept.push(term);
      loo = trialLoo;
      wf = trialWf;
    }
  }
  const model = fitPipeline(comps, kept);
  if (model === null) throw new SnapshotError('the size curve could not be fitted');

  const residuals: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const fold = fitPipeline(train, kept);
    if (fold === null) continue;
    residuals.push(comps[i]!.logMcap - predictLog(fold, comps[i]!.p, asOf).logValue);
  }
  residuals.sort((x, y) => x - y);
  const q = (f: number) => residuals[Math.min(residuals.length - 1, Math.max(0, Math.floor(f * residuals.length)))]!;
  return {
    model,
    comps: comps.length,
    compsExcludedZeroMcap: zeroMcap,
    baseLoo,
    baseWf,
    finalLoo: loo,
    finalWf: wf,
    tests,
    // The middle band: the interquartile range of the held-out residuals. Half of the traded
    // peers landed inside it; the dashboard prints it as a range, never as a promise.
    bandLow: Math.exp(q(0.25)),
    bandHigh: Math.exp(q(0.75)),
  };
}

// ---------------------------------------------------------------------------
// Token odds from the peers' record
// ---------------------------------------------------------------------------

/** Age bands for the odds table, in days tracked with no token of one's own. */
const ODDS_BANDS: { lo: number; hi: number; label: string }[] = [
  { lo: 0, hi: 180, label: 'under 6 months' },
  { lo: 180, hi: 365, label: '6-12 months' },
  { lo: 365, hi: 730, label: '1-2 years' },
  { lo: 730, hi: 1095, label: '2-3 years' },
  { lo: 1095, hi: 1825, label: '3-5 years' },
  { lo: 1825, hi: Number.POSITIVE_INFINITY, label: 'over 5 years' },
];

/** One band of the odds table: how many peers it holds, and how many of them record a token. */
export interface OddsBand {
  label: string;
  protocols: number;
  with_token: number;
  share: number;
}

export interface OddsTable {
  bands: OddsBand[];
  overall: number;
  unknownAgeShare: number;
}

/**
 * The share of protocols that record a token, by how long they have been tracked. Read off the
 * snapshot as it stands: a protocol that has run for years with no token is in the company of
 * protocols that mostly did issue one, which is what an odds figure can honestly say here.
 */
export function buildOdds(snapshot: Snapshot): OddsTable {
  const bands = ODDS_BANDS.map((b) => {
    const members = snapshot.protocols.filter((p) => {
      const age = ageDays(snapshot.as_of, p.listed_at);
      return age !== null && age >= b.lo && age < b.hi;
    });
    const withToken = members.filter(hasTokenRecord).length;
    return { label: b.label, protocols: members.length, with_token: withToken, share: members.length === 0 ? 0 : withToken / members.length };
  });
  const all = snapshot.protocols;
  const overall = all.filter(hasTokenRecord).length / Math.max(1, all.length);
  const unknown = all.filter((p) => p.listed_at === null);
  const unknownAgeShare = unknown.length === 0 ? overall : unknown.filter(hasTokenRecord).length / unknown.length;
  return { bands, overall, unknownAgeShare };
}

/** The launch odds for one protocol's age, from the peers' table. */
export function oddsFor(odds: OddsTable, age: number | null): number {
  if (age === null) return odds.unknownAgeShare;
  for (let i = 0; i < ODDS_BANDS.length; i++) {
    if (age >= ODDS_BANDS[i]!.lo && age < ODDS_BANDS[i]!.hi) return odds.bands[i]!.share;
  }
  return odds.overall;
}

// ---------------------------------------------------------------------------
// Farm plans
// ---------------------------------------------------------------------------

/** Gas for one transaction on a chain, in dollars: the plan's own stated price list. */
export function gasForChain(chain: string | null): number {
  if (chain === null) return 3;
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 12;
  if (c === 'solana') return 0.5;
  if (['arbitrum', 'base', 'optimism', 'polygon', 'bsc', 'avax', 'avalanche', 'linea', 'scroll', 'zksync era', 'mantle', 'blast', 'mode', 'taiko', 'starknet'].includes(c)) return 1.5;
  return 3;
}

/** The capital a plan puts to work, sized to the protocol's own TVL. */
export function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 150;
  if (tvl >= 10_000_000) return 100;
  return 50;
}

/** How long a plan holds: younger protocols get the longer qualifying window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 180) return 90;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

/** The headline action for a category, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and borrow nothing against it yet`;
  if (c.includes('dex') || c.includes('perps') || c.includes('derivative')) return `Trade and provide $${capital} of liquidity in ${name}'s main market on ${chain}`;
  if (c.includes('yield') || c.includes('allocator') || c.includes('curator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it in the farming wallet`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active`;
  if (c.includes('prediction')) return `Fund $${capital} and take one position in ${name}'s most liquid market`;
  if (c.includes('leveraged')) return `Open a $${capital} leveraged farming position in ${name} on ${chain} at the lowest leverage offered`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open`;
}

/** The second, activity-building step for a category. */
function secondActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Make two small repay-and-borrow cycles against the position on ${name} so the wallet shows real borrowing activity, ending with no open loan`;
  if (c.includes('dex') || c.includes('perps') || c.includes('derivative')) return `Place at least four trades across two different weeks on ${name}, so the wallet's history is spread over time, not one session`;
  if (c.includes('bridge')) return `Bridge a second, smaller amount back through ${name} in the opposite direction to complete a round trip`;
  return `Repeat the core action once more in a later week on ${name}, so the wallet shows activity in more than one period`;
}

/** The farm verdict's stated assumptions, printed on the dashboard beside the verdicts. */
export const FARM_ASSUMPTIONS = {
  communityShare: 0.02, // 2% of the launch value is assumed to reach the community
  farmerShare: 1 / 1500, // of which one active farmer is assumed to earn 1/1500
  opportunityRate: 0.05, // capital's yearly opportunity cost
  farmMultiple: 3, // expected reward must clear the plan's cost by this to read FARM
};

/** A row's farm economics: what the plan costs, what it expects, and the verdict. */
export interface FarmEconomics {
  capital: number;
  holdDays: number;
  gasTotal: number;
  planCost: number;
  expectedReward: number;
  breakevenSharePct: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
}

export function farmEconomics(implied: number, odds: number, p: SnapshotProtocol, age: number | null): FarmEconomics {
  const capital = capitalFor(p.tvl_usd);
  const holdDays = holdDaysFor(age);
  const gas = gasForChain(p.chains[0] ?? null);
  const gasTotal = Math.round(gas * 6 * 100) / 100; // setup, core action x2, two check-ins, exit
  const opportunity = (capital * FARM_ASSUMPTIONS.opportunityRate * holdDays) / 365;
  const planCost = Math.max(1, Math.round(gasTotal + opportunity));
  const expectedReward = implied * odds * FARM_ASSUMPTIONS.communityShare * FARM_ASSUMPTIONS.farmerShare;
  const breakevenSharePct = implied * odds > 0 ? (planCost / (implied * odds * FARM_ASSUMPTIONS.farmerShare)) * 100 : Number.POSITIVE_INFINITY;
  const verdict = expectedReward >= FARM_ASSUMPTIONS.farmMultiple * planCost ? 'FARM' : expectedReward >= planCost ? 'THIN' : 'SKIP';
  return { capital, holdDays, gasTotal, planCost, expectedReward: Math.round(expectedReward), breakevenSharePct, verdict };
}

const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * Six concrete steps for one protocol, each carrying its cost and its time. Built from the
 * protocol's own record — category, first chain, TVL-sized capital, age-sized hold — never from a
 * list of names. Every string lands inside the gate's 20 to 600 characters by construction and is
 * re-checked by boardIssue before anything is written.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, econ: FarmEconomics): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const gas = gasForChain(p.chains[0] ?? null);
  const steps = [
    `Set up a fresh wallet for ${p.name} alone, fund it with ${money(econ.capital)} plus gas money, and store the seed phrase offline. Cost: about ${money(gas)} of gas for the first transaction. Time: 10 minutes.`,
    `${actionFor(p, econ.capital, chain)}. Cost: ${money(econ.capital)} of capital and about ${money(gas)} of gas. Time: 15 minutes to set up.`,
    `${secondActionFor(p, chain)}. Cost: about ${money(gas * 2)} of gas across the extra transactions. Time: 20 minutes, spread over two weeks.`,
    `Hold the position for ${econ.holdDays} days without closing it; a closed position is the most common reason a wallet misses a snapshot. Cost: ${money((econ.capital * FARM_ASSUMPTIONS.opportunityRate * econ.holdDays) / 365)} of foregone yield at 5% a year. Time: ${econ.holdDays} days, checked weekly in 5 minutes.`,
    `Check ${p.name}'s governance forum and points or season page once a month for a launch announcement, and keep the wallet's activity in the current season. Cost: no gas unless a new season asks for a fresh deposit. Time: 10 minutes a month.`,
    `If a token launches, claim from the protocol's own page only, then decide to hold or sell within the first week; if nothing has launched after ${econ.holdDays * 2} days, withdraw and recycle the capital. Cost: about ${money(gas)} of gas to claim or exit. Time: 20 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------------------
// The board and the dashboard payload
// ---------------------------------------------------------------------------

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  range_low_usd: number;
  range_high_usd: number;
  odds_pct: number;
  expected_value_usd: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
  plan_cost_usd: number;
  breakeven_share_pct: number;
  farm_steps: string[];
}

/** A live-token protocol shown at the market's own value, never the model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One derivative lane's accounting line. */
export interface DerivativeGroup {
  reason: string;
  count: number;
  top: string[];
}

/** Everything the dashboard renders, written beside the page as data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  counts: { protocols: number; board: number; watchlist: number; derivative: number; live: number; comps: number };
  model: {
    slope: number;
    intercept: number;
    terms: string[];
    base_loo: number;
    base_wf: number | null;
    final_loo: number;
    final_wf: number | null;
    tests: TermTest[];
    band_low: number;
    band_high: number;
    comps_excluded_zero_mcap: number;
  };
  odds: OddsTable;
  assumptions: typeof FARM_ASSUMPTIONS;
  rows: (BoardRow & { size_value_usd: number; category_mult: number; growth_mult: number; age_mult: number })[];
  live: LiveRow[];
  derivatives: DerivativeGroup[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/** Build the ranked board and the dashboard payload from one snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const report = fitValueModel(snapshot);
  const odds = buildOdds(snapshot);
  const watch = new Set(snapshot.watchlist);

  const boardProtocols = snapshot.protocols.filter((p) => laneOf(p) === 'board');
  const scored = boardProtocols.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const parts = predictLog(report.model, p, snapshot.as_of);
    const implied = Math.max(1, Math.round(Math.exp(parts.logValue)));
    const rowOdds = oddsFor(odds, age);
    const econ = farmEconomics(implied, rowOdds, p, age);
    return { p, age, parts, implied, rowOdds, econ };
  });
  scored.sort((x, y) => y.implied - x.implied || (x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watch.has(s.p.slug),
    implied_value_usd: s.implied,
    range_low_usd: Math.max(1, Math.round(s.implied * report.bandLow)),
    range_high_usd: Math.round(s.implied * report.bandHigh),
    odds_pct: Math.round(s.rowOdds * 1000) / 10,
    expected_value_usd: Math.round(s.implied * s.rowOdds),
    verdict: s.econ.verdict,
    plan_cost_usd: s.econ.planCost,
    breakeven_share_pct: Number.isFinite(s.econ.breakevenSharePct) ? round2(s.econ.breakevenSharePct) : -1,
    farm_steps: farmSteps(s.p, s.age, s.econ),
  }));

  const live = snapshot.protocols
    .filter(hasTokenRecord)
    .sort((x, y) => (y.mcap_usd ?? 0) - (x.mcap_usd ?? 0) || (x.slug < y.slug ? -1 : 1))
    .slice(0, 40)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));

  const derivativeMap = new Map<string, SnapshotProtocol[]>();
  for (const p of snapshot.protocols) {
    if (laneOf(p) !== 'derivative') continue;
    const reason = derivativeReason(p)!;
    const list = derivativeMap.get(reason) ?? [];
    list.push(p);
    derivativeMap.set(reason, list);
  }
  const derivatives: DerivativeGroup[] = [...derivativeMap.entries()]
    .map(([reason, list]) => ({
      reason,
      count: list.length,
      top: [...list].sort((x, y) => y.tvl_usd - x.tvl_usd).slice(0, 5).map((p) => p.name),
    }))
    .sort((x, y) => y.count - x.count || (x.reason < y.reason ? -1 : 1));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    counts: {
      protocols: snapshot.protocols.length,
      board: board.length,
      watchlist: snapshot.watchlist.length,
      derivative: snapshot.protocols.filter((p) => laneOf(p) === 'derivative').length,
      live: snapshot.protocols.filter(hasTokenRecord).length,
      comps: report.comps,
    },
    model: {
      slope: round4(report.model.slope),
      intercept: round4(report.model.intercept),
      terms: report.model.terms,
      base_loo: round2(report.baseLoo),
      base_wf: report.baseWf === null ? null : round2(report.baseWf),
      final_loo: round2(report.finalLoo),
      final_wf: report.finalWf === null ? null : round2(report.finalWf),
      tests: report.tests.map((t) => ({ ...t, loo_before: round2(t.loo_before), loo_after: round2(t.loo_after), wf_before: t.wf_before === null ? null : round2(t.wf_before), wf_after: t.wf_after === null ? null : round2(t.wf_after) })),
      band_low: round4(report.bandLow),
      band_high: round4(report.bandHigh),
      comps_excluded_zero_mcap: report.compsExcludedZeroMcap,
    },
    odds,
    assumptions: FARM_ASSUMPTIONS,
    rows: board.map((row, i) => {
      const s = scored[i]!;
      return {
        ...row,
        size_value_usd: Math.round(Math.exp(s.parts.sizeLog)),
        category_mult: round4(s.parts.categoryMult),
        growth_mult: round4(s.parts.growthMult),
        age_mult: round4(s.parts.ageMult),
      };
    }),
    live,
    derivatives,
  };
  return { board, radar };
}

/** Parse and lightly validate a snapshot document. */
export function parseSnapshot(text: string): Snapshot {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SnapshotError('the snapshot is not JSON');
  }
  const snap = doc as Snapshot;
  if (typeof snap !== 'object' || snap === null || !Array.isArray(snap.protocols) || !Array.isArray(snap.watchlist)) {
    throw new SnapshotError('the snapshot holds no protocols or watchlist');
  }
  return snap;
}

/**
 * The board-side gate rows, checked before anything is written: row count, watchlist coverage,
 * rank and value order, farm step shape. Returns the first problem, or null when the board passes.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  for (const row of board) {
    if (slugs.has(row.slug)) return `slug ${row.slug} appears twice`;
    slugs.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `${row.slug}: implied value is not a positive whole number`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug}: ${row.farm_steps.length} farm steps, outside 3..12`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug}: a farm step is ${len} characters, outside 20..600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!slugs.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const byRank = [...board].sort((x, y) => x.rank - y.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `ranks are not exactly 1..${byRank.length}`;
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `implied value rises at rank ${i + 1}`;
  }
  if (board.length >= 2 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'every implied value is the same';
  return null;
}

/** The dashboard's data as a script the page loads: the same figures board.json carries. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
