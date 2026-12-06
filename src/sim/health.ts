/**
 * Health: people fall ill (more with age, poverty and a reckless streak), some end up in hospital
 * for days or weeks, some are left with a long-term condition or a disability that stops them
 * working. Where health care isn't free, a hospital stay costs money (less for those with a job,
 * whose employer insures them). Life expectancy follows income: the poor die sooner, the rich later.
 */
import { BASE_FOR, econOf, working } from './economy';
import type { Person } from './person';
import { EV } from './registry';
import { has, TRAIT } from './traits';
import type { Region } from '../world/region';
import type { Sim } from './sim';

export const HEALTH = { CHRONIC: 1, DISABLED: 2 } as const;

/** Illnesses: name, from what age, yearly chance at 70 (scaled down for the young), days in hospital, chance of a lasting condition, of a disability. */
export const ILLS: [string, number, number, number, number, number][] = [
  ['pneumonia', 0, 0.012, 6, 0, 0],
  ['a broken leg', 5, 0.006, 4, 0, 0.03],
  ['a car crash', 16, 0.004, 9, 0.05, 0.12],
  ['appendicitis', 5, 0.002, 3, 0, 0],
  ['diabetes', 30, 0.01, 4, 1, 0.02],
  ['a heart attack', 35, 0.012, 8, 0.7, 0.08],
  ['a stroke', 40, 0.009, 14, 0.5, 0.3],
  ['cancer', 30, 0.011, 18, 0.6, 0.1],
  ['kidney disease', 40, 0.004, 7, 1, 0.05],
  ['a bad back', 25, 0.006, 2, 0.3, 0.25],
  ['depression', 15, 0.008, 12, 0.5, 0.15],
];

/** Death-rate factor from income (against the country's usual pay) and lasting conditions. */
export function healthFactor(sim: Sim, p: Person, r: Region | undefined): number {
  let f = 1;
  if (p.health & HEALTH.CHRONIC) f *= 1.6;
  if (p.health & HEALTH.DISABLED) f *= 1.25;
  if (has(p, TRAIT.RECKLESS)) f *= 1.15;
  if (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') {
    const e = econOf(sim, r);
    const typical = 45000 * e.wage;
    const ratio = Math.max(0.05, p.lastIncome / typical);
    // About ten years between the poorest and the richest.
    f *= Math.max(0.72, Math.min(1.4, 1 - 0.17 * Math.log2(ratio)));
    if (!e.rules.uhc && ratio < 0.6) f *= 1.12;
  }
  return f;
}

/** A few months of someone's health: maybe an illness, a hospital stay, a bill, a lasting condition. */
const RATES = new Float64Array(64);

export function healthCheck(sim: Sim, p: Person, age: number, months: number) {
  const rng = sim.rng;
  const today = sim.clock.day;
  // Age makes everything likelier; so do hunger, the street and recklessness.
  const ageF = Math.pow(Math.max(5, age) / 70, 2);
  let risk = 1;
  if (p.hungry >= 3) risk *= 1.6;
  if (!p.housed) risk *= 1.5;
  if (has(p, TRAIT.RECKLESS)) risk *= 1.4;
  // One draw for whether anything happens, then which it was (by how likely each is).
  const reckless = has(p, TRAIT.RECKLESS);
  let total = 0;
  for (let i = 0; i < ILLS.length; i++) {
    const [name, from, yearly] = ILLS[i];
    RATES[i] = age < from ? 0 : Math.min(0.5, yearly * (name === 'a car crash' || name === 'a broken leg' ? (reckless ? 2.5 : 1) : ageF) * risk);
    total += RATES[i];
  }
  if (total <= 0 || !rng.chance(1 - Math.pow(1 - Math.min(0.9, total), months / 12))) return;
  let u = rng.next() * total, k = 0;
  while (k < ILLS.length - 1 && (u -= RATES[k]) > 0) k++;
  {
    const [name, , , days, chronic, disabled] = ILLS[k];
    const stay = Math.max(1, Math.round(days * (0.5 + rng.next())));
    p.sickUntil = today + stay;
    sim.reg.event(p.id, today, EV.ILL, sim.reg.str(`${name}, ${stay} day${stay === 1 ? '' : 's'} in hospital`));
    if (sim.tally) sim.tally.hospital++;
    const r = sim.regions.get(p.regionId);
    const e = econOf(sim, r);
    if (!e.rules.uhc) {
      // A day in hospital, less what insurance pays.
      const bill = stay * BASE_FOR.hospitalDay * e.cost * (working(p) ? 0.2 : p.lifeStage === 'RETIRED' ? 0.25 : 1);
      payBill(sim, p, bill);
    }
    if (chronic && rng.chance(chronic)) p.health |= HEALTH.CHRONIC;
    if (disabled && rng.chance(disabled) && !(p.health & HEALTH.DISABLED) && age >= 16) {
      p.health |= HEALTH.DISABLED;
      sim.reg.event(p.id, today, EV.DISABLED, 0);
      if (working(p)) {
        sim.setJob(p, null);
        p.workPending = false;
      }
    }
  }
}

/** A bill someone can't fully pay falls on the household's grown-ups (and into debt). */
function payBill(sim: Sim, p: Person, bill: number) {
  let payer = p;
  if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED' && p.householdId != null) {
    const hh = sim.households.get(p.householdId);
    if (hh) for (const id of hh.members) {
      const q = sim.persons.get(id);
      if (q && (q.lifeStage === 'ADULT' || q.lifeStage === 'RETIRED')) {
        payer = q;
        break;
      }
    }
  }
  payer.cash -= bill;
}

/** Ages at death by income fifth (against the country's usual pay), for life expectancy by income. */
export function noteDeath(sim: Sim, p: Person, age: number) {
  if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') return;
  const e = econOf(sim, sim.regions.get(p.regionId));
  const ratio = p.lastIncome / (45000 * e.wage);
  const k = ratio < 0.35 ? 0 : ratio < 0.7 ? 1 : ratio < 1.2 ? 2 : ratio < 2.2 ? 3 : 4;
  const L = sim.lifeByIncome;
  L[k] += age;
  L[k + 5]++;
}

/** Older deaths count for less (so the numbers are about recent years). */
export function fadeLife(sim: Sim) {
  const L = sim.lifeByIncome;
  for (let i = 0; i < 10; i++) L[i] *= 0.85;
}
