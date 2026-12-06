/**
 * Town governments. Every town (all its grid cells together) elects a mayor from the people
 * living there every four years. The mayor sets a local income tax and splits the budget between
 * schools, health care, police and roads; how much each gets shows: better schools send more
 * people to college, better clinics mean longer lives, more police means less crime and more
 * criminals caught, better roads mean cheaper getting about.
 */
import { YEAR_DAYS } from './clock';
import type { Person } from './person';
import { EV } from './registry';
import { has, TRAIT } from './traits';
import type { Region } from '../world/region';
import type { Sim } from './sim';

/** Spending areas. */
export const AREA = { SCHOOLS: 0, HEALTH: 1, POLICE: 2, ROADS: 3 } as const;
export const AREA_NAMES = ['Schools', 'Health', 'Police', 'Roads'];

export interface TownHistory {
  y: number[];
  pop: number[];
  /** Median income after tax and median net worth of adults; unemployment rate; home price index. */
  inc: number[];
  worth: number[];
  unemp: number[];
  price: number[];
}
export const newHistory = (): TownHistory => ({ y: [], pop: [], inc: [], worth: [], unemp: [], price: [] });

export interface Gov {
  key: string;
  town: string;
  country: number;
  /** The town's biggest cell (where its candidates come from). */
  region: number;
  mayor: number;
  /** Day the mayor took office; day of the next election; terms served. */
  since: number;
  next: number;
  terms: number;
  /** Local income tax. */
  tax: number;
  /** Shares of the budget by AREA, and what they buy against the usual (0.6-1.6). */
  spend: number[];
  q: number[];
  treasury: number;
  revenue: number;
  residents: number;
  /** Crimes this year and last. */
  crimes: number;
  crimesLast: number;
  /** Former mayors, most recent last. */
  past: number[];
  hist: TownHistory;
}

export const govKey = (sim: Sim, r: Region) => sim.townKey(r);

/** The government of the town a region belongs to (set up on first use). */
export function govOf(sim: Sim, r: Region): Gov {
  const k = govKey(sim, r);
  if (r.gov && r.gov.key === k) return r.gov;
  let g = sim.govs.get(k);
  // Saved before towns knew their state: the government keyed by name and country alone carries on.
  const old = `${sim.label(r)}\u0000${sim.countryOf(r)}`;
  if (!g && sim.govs.has(old)) {
    g = sim.govs.get(old)!;
    sim.govs.delete(old);
    g.key = k;
    sim.govs.set(k, g);
  }
  if (!g) {
    g = {
      key: k, town: sim.label(r), country: sim.countryOf(r), region: r.id,
      mayor: 0, since: 0, next: sim.clock.day + sim.rng.int(4 * YEAR_DAYS), terms: 0,
      tax: 0.015 + sim.rng.next() * 0.01, spend: [0.32, 0.28, 0.24, 0.16], q: [1, 1, 1, 1],
      treasury: 0, revenue: 0, residents: 0, crimes: 0, crimesLast: 0, past: [], hist: newHistory(),
    };
    sim.govs.set(k, g);
  }
  r.gov = g;
  return g;
}

/** A government's quality factor for an area, for a region (1 where there's none yet). */
export const govQ = (r: Region | undefined, area: number) => (r?.gov ? r.gov.q[area] : 1);

/** Someone's standing as a candidate. */
function standing(p: Person, friends: number): number {
  let s = p.talent * 1.5 + Math.log10(1 + Math.max(0, p.cash)) / 5 + friends * 0.08;
  if (has(p, TRAIT.AMBITIOUS)) s += 0.6;
  if (has(p, TRAIT.SOCIABLE)) s += 0.35;
  if (has(p, TRAIT.KIND)) s += 0.2;
  if (has(p, TRAIT.LAZY)) s -= 0.5;
  if (has(p, TRAIT.HOMEBODY)) s -= 0.3;
  if (p.record) s -= 1.2;
  if (p.owns) s += 0.25;
  return s;
}

/** What a mayor wants: tax and spending by character. */
export function platform(sim: Sim, g: Gov, p: Person) {
  const rng = sim.rng;
  let tax = 0.02 + (rng.next() - 0.5) * 0.008;
  const s = [0.3, 0.28, 0.24, 0.18];
  if (has(p, TRAIT.KIND)) (tax += 0.008), (s[AREA.HEALTH] += 0.08), (s[AREA.SCHOOLS] += 0.05);
  if (has(p, TRAIT.FRUGAL)) tax -= 0.006;
  if (has(p, TRAIT.AMBITIOUS)) (s[AREA.ROADS] += 0.08), (s[AREA.SCHOOLS] += 0.04);
  if (has(p, TRAIT.RECKLESS)) s[AREA.POLICE] -= 0.06;
  if (p.owns) tax -= 0.005;
  // A town with much crime wants police.
  // More crime than a typical US town (about 4 offences per 100 people a year): more for police.
  if (g.residents > 0 && g.crimesLast / g.residents > 0.05) s[AREA.POLICE] += 0.1;
  for (let i = 0; i < 4; i++) s[i] = Math.max(0.05, s[i] + (rng.next() - 0.5) * 0.06);
  const sum = s.reduce((a, b) => a + b, 0);
  g.spend = s.map((v) => v / sum);
  g.tax = Math.max(0, Math.min(0.05, tax));
}

/** An election: up to three candidates from town; standing, being the mayor and the economy decide. */
export function election(sim: Sim, g: Gov) {
  const today = sim.clock.day;
  g.next = today + 4 * YEAR_DAYS;
  const list = sim.localsIn(g.region);
  if (!list || list.length < 3) return;
  const cands: { p: Person; s: number }[] = [];
  for (let k = 0; k < 40; k++) {
    const q = list[sim.rng.int(list.length)];
    if (q.slot < 0 || q.prisonUntil > today || cands.some((c) => c.p === q)) continue;
    const age = (today - q.birthDay) / YEAR_DAYS;
    if (age < 30 || age > 78) continue;
    let f = 0;
    if (q.f0) f++;
    if (q.f1) f++;
    if (q.f2) f++;
    if (q.f3) f++;
    cands.push({ p: q, s: standing(q, f) });
  }
  const mayor = g.mayor ? sim.persons.get(g.mayor) : undefined;
  if (mayor && mayor.slot >= 0 && mayor.regionId >= 0 && govKey(sim, sim.regions.get(mayor.regionId)!) === g.key && !cands.some((c) => c.p === mayor) && mayor.prisonUntil <= today) {
    // Incumbents run again (most of them), helped by good times.
    if (sim.rng.chance(0.8)) cands.push({ p: mayor, s: standing(mayor, 2) + (sim.market.phase === 2 ? -0.2 : 0.5) });
  }
  cands.sort((a, b) => b.s - a.s);
  const run = cands.slice(0, 3);
  if (!run.length) return;
  const w = run.map((c) => Math.exp(1.6 * c.s));
  const tot = w.reduce((a, b) => a + b, 0);
  let u = sim.rng.next() * tot, k = 0;
  while (k < w.length - 1 && (u -= w[k]) > 0) k++;
  const win = run[k].p;
  const share = Math.round((100 * w[k]) / tot);
  const again = win.id === g.mayor;
  if (!again) {
    if (g.mayor) {
      g.past.push(g.mayor);
      if (g.past.length > 30) g.past.shift();
    }
    g.mayor = win.id;
    g.since = today;
    g.terms = 1;
  } else g.terms++;
  platform(sim, g, win);
  sim.reg.event(win.id, today, EV.ELECTED, sim.reg.str(g.town));
  for (const c of run) if (c.p !== win) sim.reg.event(c.p.id, today, EV.LOST_VOTE, sim.reg.str(g.town));
  if (sim.tally) sim.tally.elections++;
  const big = g.residents >= 20000;
  if (sim.isFav(win.id) || big) sim.chron([win.id, `${again ? ' re-elected' : ' elected'} mayor of ${g.town}${run.length > 1 ? ` with ${Math.max(share, Math.ceil(100 / run.length))}% of the vote` : ''}`], sim.isFav(win.id), big && g.residents >= 200000);
}

/**
 * A town's year: taxes in from what its people earned, spending out, what that buys; an
 * election when one's due (or the mayor has died or moved away).
 */
export function govYear(sim: Sim, g: Gov, incomeSum: number) {
  g.revenue = incomeSum * g.tax;
  const spend = g.revenue + Math.max(0, g.treasury) * 0.2;
  g.treasury += g.revenue - spend;
  // What the budget buys, against a town taxing 2% and spending evenly.
  const level = incomeSum > 0 ? spend / (0.02 * incomeSum) : 0;
  for (let i = 0; i < 4; i++) g.q[i] = Math.max(0.6, Math.min(1.6, 0.65 + 0.35 * level * (g.spend[i] / 0.25)));
  g.crimesLast = g.crimes;
  g.crimes = 0;
  const today = sim.clock.day;
  const m = g.mayor ? sim.persons.get(g.mayor) : undefined;
  const gone = g.mayor && (!m || m.state === 'DEAD' || (m.regionId >= 0 && sim.label(sim.regions.get(m.regionId)!) !== g.town));
  // Hamlets have no council.
  if (g.residents < 30) return;
  if (today >= g.next || gone || !g.mayor) election(sim, g);
}
