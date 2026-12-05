/**
 * The yearly round: the economy's year, every business's staff and accounts, every town's
 * figures, budget and (when due) election, the housing market, who rents from which landlord,
 * and a line in the history books (the world's and each town's) for the charts.
 */
import { YEAR_DAYS } from './clock';
import { businessYear, countStaff, resetCounts } from './business';
import { econOf, netWorth, TENURE, working } from './economy';
import { govOf, govYear, type Gov, type TownHistory } from './gov';
import { fadeLife } from './health';
import { housingYear, marketYear } from './market';
import type { Person } from './person';
import type { Sim } from './sim';

/** The world's yearly figures, for the charts. */
export interface EconHistory {
  y: number[];
  /** Median income after tax and median net worth of adults (money of the time). */
  inc: number[];
  worth: number[];
  /** Unemployment rate, home price index (homes weighted), inflation, real growth, stock index, crimes per 1,000. */
  unemp: number[];
  price: number[];
  infl: number[];
  growth: number[];
  stock: number[];
  crime: number[];
}
export const newEconHistory = (): EconHistory => ({ y: [], inc: [], worth: [], unemp: [], price: [], infl: [], growth: [], stock: [], crime: [] });

/** Log-spaced buckets for medians without sorting: 4 per doubling from 100 (in the money of the time). */
const NB = 80;
function bucket(v: number, base: number) {
  if (v <= 0) return 0;
  const b = Math.floor(Math.log2(v / base) * 4) + 2;
  return b < 1 ? 1 : b >= NB ? NB - 1 : b;
}
function median(h: Uint32Array, off: number, n: number, base: number) {
  if (!n) return 0;
  let acc = 0;
  for (let b = 0; b < NB; b++) {
    const c = h[off + b];
    if (acc + c >= n / 2) {
      if (b === 0) return 0;
      // Inside the bucket, spread evenly.
      const f = c ? (n / 2 - acc) / c : 0.5;
      return base * Math.pow(2, (b - 2 + f) / 4);
    }
    acc += c;
  }
  return base * Math.pow(2, (NB - 2) / 4);
}

interface Agg {
  g: Gov;
  n: number;
  adults: number;
  work: number;
  unemp: number;
  inc: number;
  h: Uint32Array;
}

/** Keep a history's whole span, the distant past at a coarser grain. */
function thin(h: Record<string, number[]>, max: number) {
  const len = h.y.length;
  if (len <= max) return;
  for (const k of Object.keys(h)) h[k] = h[k].filter((_, i) => i >= len - max / 2 || i % 2 === 0);
}

function push(h: TownHistory | EconHistory, vals: Record<string, number>, max: number) {
  for (const k of Object.keys(vals)) (h as unknown as Record<string, number[]>)[k].push(vals[k]);
  thin(h as unknown as Record<string, number[]>, max);
}

export function societyYear(sim: Sim) {
  const year = sim.clock.simYear - 1;
  const today = sim.clock.day;
  marketYear(sim);
  fadeLife(sim);
  resetCounts(sim);
  const base = 100 * sim.market.cpi;
  const towns = new Map<Gov, Agg>();
  const world = new Uint32Array(NB * 2);
  let wAdults = 0, wWork = 0, wUnemp = 0;
  const landlords = new Map<number, Person[]>();
  let lastId = NaN, agg: Agg | undefined;
  for (const p of sim.alive) {
    countStaff(sim, p);
    const st = p.lifeStage;
    const age = (today - p.birthDay) / YEAR_DAYS;
    if (p.origin < 0 && age >= 14 && age < 19) p.origin = originOf(sim, p);
    if (p.homes) {
      let l = landlords.get(p.homesAt);
      if (!l) landlords.set(p.homesAt, (l = []));
      l.push(p);
    }
    if (p.state === 'MIGRATING') continue;
    if (p.regionId !== lastId) {
      lastId = p.regionId;
      const r = sim.regions.get(lastId);
      agg = undefined;
      if (r) {
        const g = govOf(sim, r);
        agg = towns.get(g);
        if (!agg) towns.set(g, (agg = { g, n: 0, adults: 0, work: 0, unemp: 0, inc: 0, h: new Uint32Array(NB * 2) }));
      }
    }
    if (!agg) continue;
    agg.n++;
    if (st !== 'ADULT' && st !== 'RETIRED') continue;
    agg.adults++;
    wAdults++;
    agg.inc += p.lastIncome;
    const bi = bucket(p.lastIncome, base), bw = NB + bucket(netWorth(sim, p), base);
    agg.h[bi]++;
    agg.h[bw]++;
    world[bi]++;
    world[bw]++;
    if (st === 'ADULT' && !p.study && p.prisonUntil <= today && !(p.health & 2)) {
      if (working(p)) {
        agg.work++;
        wWork++;
      } else {
        agg.unemp++;
        wUnemp++;
      }
    }
  }
  businessYear(sim);
  // Towns: their figures, budgets, elections, history.
  let crimes = 0;
  for (const [g, a] of towns) {
    g.residents = a.n;
    crimes += g.crimes;
    govYear(sim, g, a.inc);
    if (a.n >= 20) {
      push(g.hist, {
        y: year, pop: a.n,
        inc: median(a.h, 0, a.adults, base), worth: median(a.h, NB, a.adults, base),
        unemp: a.work + a.unemp ? a.unemp / (a.work + a.unemp) : 0,
        price: 0,
      }, 240);
    }
  }
  // Housing markets, and each town's price index (its cells weighted by homes).
  const px = new Map<Gov, { s: number; w: number }>();
  let wp = 0, ww = 0;
  for (const r of sim.regions.all()) {
    housingYear(sim, r);
    if (!r.homeCap || !r.gov) continue;
    let o = px.get(r.gov);
    if (!o) px.set(r.gov, (o = { s: 0, w: 0 }));
    o.s += r.priceIndex * r.homeCap;
    o.w += r.homeCap;
    if (r.residents > 0) {
      wp += r.priceIndex * r.homeCap;
      ww += r.homeCap;
    }
  }
  for (const [g, o] of px) {
    const h = g.hist;
    if (h.y.length && h.y[h.y.length - 1] === year) h.price[h.price.length - 1] = o.s / o.w;
  }
  assignLandlords(sim, landlords);
  const m = sim.market;
  push(sim.econHistory, {
    y: year,
    inc: median(world, 0, wAdults, base), worth: median(world, NB, wAdults, base),
    unemp: wWork + wUnemp ? wUnemp / (wWork + wUnemp) : 0,
    price: ww ? wp / ww : 1,
    infl: m.inflation, growth: m.growth, stock: m.stock,
    crime: sim.alive.length ? (crimes * 1000) / sim.alive.length : 0,
  }, 4000);
  // Towns' taxes and services have changed: their wage and price levels are worked out again.
  for (const r of sim.regions.all()) r.econ = undefined;
  // Governments of towns nobody lives in any more are dissolved.
  for (const [k, g] of sim.govs) if (!towns.has(g) && !g.residents) sim.govs.delete(k);
  for (const g of sim.govs.values()) if (!towns.has(g)) g.residents = 0;
}

/** How well off the household someone grows up in is: 0 (poorest fifth) to 4 (richest). */
function originOf(sim: Sim, p: Person): number {
  const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
  if (!hh) return 0;
  let inc = 0;
  for (const id of hh.members) inc += sim.persons.get(id)?.lastIncome ?? 0;
  const e = econOf(sim, sim.regions.get(p.regionId));
  const ratio = inc / Math.max(1, hh.members.size) / (20000 * e.pay);
  return ratio < 0.35 ? 0 : ratio < 0.6 ? 1 : ratio < 1 ? 2 : ratio < 1.7 ? 3 : 4;
}

/** Renting households take their landlords: the one they had while it still lets homes there, else one with a home free. */
function assignLandlords(sim: Sim, landlords: Map<number, Person[]>) {
  const room = new Map<number, number>();
  for (const l of landlords.values()) for (const p of l) room.set(p.id, p.homes);
  const waiting: { hh: import('./household').Household; rid: number }[] = [];
  for (const hh of sim.households.values()) {
    if (hh.regionId == null || hh.tenure !== TENURE.RENT || hh.migrating) {
      hh.landlord = 0;
      continue;
    }
    const left = hh.landlord ? room.get(hh.landlord) : undefined;
    const lp = hh.landlord ? sim.persons.get(hh.landlord) : undefined;
    if (left && lp && lp.homesAt === hh.regionId && !hh.members.has(lp.id)) {
      room.set(hh.landlord, left - 1);
      continue;
    }
    hh.landlord = 0;
    if (landlords.has(hh.regionId)) waiting.push({ hh, rid: hh.regionId });
  }
  for (const { hh, rid } of waiting) {
    for (const p of landlords.get(rid)!) {
      const left = room.get(p.id) ?? 0;
      if (left > 0 && !hh.members.has(p.id)) {
        hh.landlord = p.id;
        room.set(p.id, left - 1);
        break;
      }
    }
  }
}

/** The richest families: living grown-ups by family name and country, wealth together. */
export function dynasties(sim: Sim, limit = 15) {
  const fam = new Map<string, { name: string; country: number; worth: number; n: number; top: Person; topW: number }>();
  let lastR = NaN, ci = -1;
  for (const p of sim.alive) {
    if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
    if (p.regionId !== lastR) {
      lastR = p.regionId;
      const r = sim.regions.get(lastR);
      ci = r ? sim.countryOf(r) : -1;
    }
    const w = netWorth(sim, p);
    const k = `${p.last}\u0000${ci}`;
    let f = fam.get(k);
    if (!f) fam.set(k, (f = { name: p.last, country: ci, worth: 0, n: 0, top: p, topW: -Infinity }));
    f.worth += w;
    f.n++;
    if (w > f.topW) {
      f.topW = w;
      f.top = p;
    }
  }
  return [...fam.values()].sort((a, b) => b.worth - a.worth).slice(0, limit);
}
