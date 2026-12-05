/**
 * The wider economy: booms and recessions, inflation, a stock market people invest their savings
 * in (which can crash), home prices that rise in towns filling up and fall in those emptying,
 * building where homes run out, and landlords who let out the homes they own.
 *
 * Prices and wages carry the inflation (`cpi`, `wageIdx` scale every cost and pay level). When
 * prices have risen a hundredfold the currency is reformed: 100 old dollars become one new dollar,
 * everywhere at once, so long histories keep sensible numbers.
 */
import type { Household } from './household';
import type { Person } from './person';
import type { Sim } from './sim';
import type { Region } from '../world/region';
import { ROLE } from '../shared/types';

export interface Market {
  /** Real growth this year, and its trend-free level (log). */
  growth: number;
  level: number;
  inflation: number;
  /** Consumer prices and pay, against the world's first year; prices a year ago (rents follow them: leases run a year). */
  cpi: number;
  cpiLag: number;
  wageIdx: number;
  /** Price of one unit of the stock index, and its return this year. */
  stock: number;
  stockRet: number;
  /** 0 normal, 1 boom, 2 recession. */
  phase: number;
  /** Years in the current phase. */
  phaseYears: number;
  /** Currency reforms so far. */
  reforms: number;
}

export const newMarket = (): Market => ({ growth: 0.022, level: 0, inflation: 0.022, cpi: 1, cpiLag: 1, wageIdx: 1, stock: 100, stockRet: 0.06, phase: 0, phaseYears: 0, reforms: 0 });

export const PHASE_NAMES = ['Steady', 'Boom', 'Recession'];

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
function normal(sim: Sim) {
  const r = sim.rng;
  return Math.sqrt(-2 * Math.log(1 - r.next())) * Math.cos(2 * Math.PI * r.next());
}

/** Layoffs against a normal year (more in recessions, fewer in booms). */
export function layoffFactor(sim: Sim) {
  return clamp(1 - 22 * (sim.market.growth - 0.022), 0.55, 3);
}
/** Hiring against a normal year. */
export function hiringFactor(sim: Sim) {
  return clamp(1 + 12 * (sim.market.growth - 0.022), 0.45, 1.4);
}

/** The year's economy: growth, prices, pay and shares; reported in the chronicle when it turns. */
export function marketYear(sim: Sim) {
  const m = sim.market, rng = sim.rng;
  let g = 0.55 * m.growth + 0.45 * 0.022 + normal(sim) * 0.012;
  // Shocks: a financial crisis, a war, a pandemic, a bubble bursting.
  const shock = m.phase !== 2 && rng.chance(0.06);
  if (shock) g -= 0.03 + rng.next() * 0.05;
  g = clamp(g, -0.12, 0.09);
  m.growth = g;
  // Output against its trend: recessions leave a dent that closes over a few years.
  m.level = m.level * 0.75 + (g - 0.022);
  const was = m.phase;
  m.phase = g < -0.002 ? 2 : g > 0.036 ? 1 : 0;
  m.phaseYears = m.phase === was ? m.phaseYears + 1 : 1;
  let infl = 0.55 * m.inflation + 0.45 * (0.024 + 0.35 * (g - 0.022)) + normal(sim) * 0.007;
  // Now and then prices run away for a while.
  if (rng.chance(0.012)) infl += 0.04 + rng.next() * 0.1;
  infl = clamp(infl, -0.03, 0.45);
  m.inflation = infl;
  m.cpiLag = m.cpi;
  m.cpi *= 1 + infl;
  // Pay follows prices, plus the boom (or the slump); in a recession it stalls.
  const real = Math.exp(m.level * 0.8);
  const idx0 = m.wageIdx;
  m.wageIdx = Math.max(m.wageIdx * (m.phase === 2 ? 1.004 : 1), m.cpi * real);
  // Everyone's pay (and the pay pensions are figured from) keeps up: a yearly cost-of-living raise.
  const cola = m.wageIdx / idx0;
  if (cola !== 1) for (const p of sim.alive) {
    p.wage *= cola;
    p.peak *= cola;
  }
  let ret = 0.08 + infl + 2.2 * (g - 0.022) + normal(sim) * 0.15;
  const crash = rng.chance(shock ? 0.4 : 0.012);
  if (crash) ret = -(0.2 + rng.next() * 0.3);
  ret = Math.max(-0.6, ret);
  m.stockRet = ret;
  m.stock *= 1 + ret;
  const y = sim.clock.calYear(sim.clock.simYear - 1);
  if (m.phase === 2 && was !== 2) sim.chron([`Recession: the world economy shrinks ${(Math.abs(g) * 100).toFixed(1)}% in ${y}`], false, true);
  else if (m.phase === 0 && was === 2) sim.chron([`The recession ends`], false, false);
  if (m.phase === 1 && was !== 1) sim.chron([`Boom: the world economy grows ${(g * 100).toFixed(1)}% in ${y}`], false, false);
  if (crash) sim.chron([`Stock market crash: shares lose ${Math.round(-ret * 100)}%`], false, true);
  if (infl >= 0.1) sim.chron([`Prices rise ${Math.round(infl * 100)}% in a year`], false, infl >= 0.2);
  if (sim.tally) {
    if (m.phase === 2) sim.tally.recessions++;
    if (crash) sim.tally.crashes++;
  }
  // Every town's wages and prices move with it.
  for (const r of sim.regions.all()) r.econ = undefined;
  if (m.cpi >= 100) reform(sim, 100);
  if (m.stock >= 1e5) split(sim, 1000);
}

/** Currency reform: every amount of money in the world is divided by f. */
function reform(sim: Sim, f: number) {
  const m = sim.market;
  m.cpi /= f;
  m.cpiLag /= f;
  m.wageIdx /= f;
  m.stock /= f;
  m.reforms++;
  for (const p of sim.alive) {
    p.cash /= f;
    p.loan /= f;
    p.wage /= f;
    p.peak /= f;
    p.lastIncome /= f;
  }
  for (const hh of sim.households.values()) {
    hh.price /= f;
    hh.mortgage /= f;
    hh.estate /= f;
    hh.buyIdx /= f;
  }
  for (const b of sim.businesses.values()) {
    b.cash /= f;
    b.wages /= f;
    b.revenue /= f;
    b.profit /= f;
  }
  for (const g of sim.govs.values()) {
    g.treasury /= f;
    g.revenue /= f;
    for (const k of ['inc', 'worth'] as const) for (let i = 0; i < g.hist[k].length; i++) g.hist[k][i] /= f;
  }
  const H = sim.econHistory;
  for (let i = 0; i < H.inc.length; i++) {
    H.inc[i] /= f;
    H.worth[i] /= f;
  }
  for (const r of sim.regions.all()) r.econ = undefined;
  const t = sim.tally;
  if (t) {
    t.before.income /= f;
    t.before.wealth /= f;
    // Prices and shares over the skip are compared in the new money.
    t.cpi0 /= f;
    t.stock0 /= f;
  }
  sim.chron([`Currency reform: ${f} old dollars become 1 new dollar`], false, true);
}

/** A stock split: each unit of the index becomes f (the price falls to match). */
function split(sim: Sim, f: number) {
  sim.market.stock /= f;
  for (const p of sim.alive) if (p.shares) p.shares *= f;
  for (let i = 0; i < sim.econHistory.stock.length; i++) sim.econHistory.stock[i] /= f;
  if (sim.tally) sim.tally.stock0 /= f;
}

/** What someone's shares are worth. */
export const sharesValue = (sim: Sim, p: Person) => p.shares * sim.market.stock;

/**
 * Savings at work: a household with a good cushion puts some of the rest into shares; one short of
 * cash sells shares first.
 */
export function invest(sim: Sim, p: Person, monthlySpend: number, frugal: boolean, reckless: boolean) {
  const stock = sim.market.stock;
  if (p.cash < 0 && p.shares > 0) {
    const sell = Math.min(p.shares, -p.cash / stock);
    p.shares -= sell;
    p.cash += sell * stock;
    return;
  }
  const cushion = monthlySpend * (frugal ? 8 : 5);
  if (p.cash > cushion * 1.5) {
    const put = (p.cash - cushion) * (reckless ? 0.8 : frugal ? 0.6 : 0.45);
    p.cash -= put;
    p.shares += put / stock;
  }
}

/** Value of a home a household owns, at today's prices in its town. */
export function homeValue(sim: Sim, hh: Household): number {
  if (!hh.tenure || hh.regionId == null) return 0;
  const r = sim.regions.get(hh.regionId);
  const now = (r?.priceIndex ?? 1) * sim.market.cpi;
  return hh.price * (now / (hh.buyIdx || now));
}

/** The price level a home bought today is measured against. */
export const priceLevel = (sim: Sim, r: Region | undefined) => (r?.priceIndex ?? 1) * sim.market.cpi;

/**
 * A town's year in the housing market: prices follow how full the town is and whether it's
 * growing; where homes run short, builders add more (more when prices are high).
 */
export function housingYear(sim: Sim, r: Region) {
  if (!r.homeCap || r.residents <= 0) {
    r.priceIndex += (1 - r.priceIndex) * 0.05;
    return;
  }
  const full = r.occHomes / Math.max(1, r.homeCap);
  // Growth counts for less in a hamlet (a family moving in is not a boom).
  const growth = ((r.residents - r.popLastYear) / Math.max(30, r.popLastYear)) * Math.min(1, r.residents / 300);
  // Demand: people arriving or leaving, the economy, and (when homes are scarce) how scarce.
  let d = 0.3 * clamp(growth, -0.15, 0.15) + 0.2 * (sim.market.growth - 0.022) + (sim.rng.next() - 0.5) * 0.02;
  if (full > 0.92) d += 0.5 * (full - 0.92);
  // Slowly back towards normal.
  d -= 0.08 * Math.log(r.priceIndex);
  r.priceIndex = clamp(r.priceIndex * Math.exp(clamp(d, -0.1, 0.1)), 0.4, 3.5);
  // Builders answer scarcity and high prices (in a world built from scratch, the town does).
  if (full > 0.95 && !sim.land) {
    const add = Math.max(1, Math.round(r.homeCap * (0.01 + sim.rng.next() * 0.015 + 0.03 * Math.max(0, r.priceIndex - 1))));
    buildHomes(sim, r, add);
  }
}

/** New homes in a town: on the map, as new flats in its residential buildings. */
export function buildHomes(sim: Sim, r: Region, n: number) {
  r.built += n;
  r.homeCap += n;
  if (r.state === 'ACTIVE' && r.detail) addUnits(sim, r, n, sim.rng.int(1e9));
  if (sim.tally) sim.tally.homesBuilt += n;
}

/** Spread `n` new homes over a loaded town's residential buildings (bigger ones take more). */
export function addUnits(sim: Sim, r: Region, n: number, seed: number) {
  const homes = r.buildingIds.map((id) => sim.buildings.get(id)!).filter((b) => b && b.has(ROLE.HOME));
  if (!homes.length) return;
  let x = seed >>> 0;
  for (let k = 0; k < n; k++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const b = homes[x % homes.length];
    b.homeCap++;
    sim.touchFree(b);
  }
}

/**
 * Landlords: a household well off enough buys a home to let out. It pays (cash) at today's price
 * in their town; rent comes in each month (see rentIncome).
 */
export function maybeBuyRental(sim: Sim, p: Person, r: Region | undefined, price: number, monthlySpend: number, months: number, keen: boolean) {
  if (!r || (p.homes && p.homesAt !== r.id)) return;
  const free = p.cash + p.shares * sim.market.stock - monthlySpend * 12;
  if (free < price * 1.6) return;
  if (!sim.rng.chance(Math.min(1, (keen ? 0.08 : 0.03) * months / 12))) return;
  // Sell shares to pay, if need be.
  if (p.cash < price) {
    const need = (price - p.cash) / sim.market.stock;
    p.shares = Math.max(0, p.shares - need);
    p.cash = price;
  }
  p.cash -= price;
  p.homes++;
  p.homesAt = r.id;
  if (sim.tally) sim.tally.rentalsBought++;
}

/** A landlord's rent for the months since, after upkeep: their homes, let at the town's rent (most of them occupied). */
export function rentIncome(sim: Sim, p: Person, monthlyRent: number, months: number) {
  if (!p.homes) return 0;
  const r = sim.regions.get(p.homesAt);
  const full = r && r.homeCap ? Math.min(1, r.occHomes / r.homeCap) : 0.9;
  return p.homes * monthlyRent * full * 0.7 * months;
}

/** Sell a let home (short of money, or nobody to take it on). */
export function sellRental(_sim: Sim, p: Person, value: number) {
  if (!p.homes) return;
  p.homes--;
  p.cash += value * 0.95;
  if (!p.homes) p.homesAt = -1;
}
