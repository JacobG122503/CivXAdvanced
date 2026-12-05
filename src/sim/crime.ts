/**
 * Crime: poverty, being out of work, youth and a reckless streak make it likelier; kindness,
 * a good job and a well-policed town make it rarer. Victims lose money. Some offenders are
 * caught and go to prison (more often where police are well funded); a criminal record makes
 * the next job harder to get and pays less.
 */
import { econOf, working } from './economy';
import { AREA, govOf, govQ } from './gov';
import { hiringFactor } from './market';
import type { Person } from './person';
import { EV } from './registry';
import { has, TRAIT } from './traits';
import type { Sim } from './sim';

/** Crimes: what, how much is taken (US$ at US prices), the chance of prison when caught and the sentence (months). */
const CRIMES: [string, number, number, number, number][] = [
  ['shoplifting', 150, 0.15, 1, 4],
  ['theft', 900, 0.35, 2, 10],
  ['burglary', 4000, 0.7, 6, 30],
  ['robbery', 1500, 0.9, 18, 72],
  ['assault', 0, 0.6, 6, 36],
  ['drug dealing', 6000, 0.65, 8, 48],
  ['fraud', 60000, 0.75, 12, 72],
  ['car theft', 8000, 0.6, 6, 24],
];

const inPrison = (sim: Sim, p: Person) => p.prisonUntil > sim.clock.day;
export { inPrison };

/** A few months of someone's life on the wrong side of the law (or not). */
export function crimeCheck(sim: Sim, p: Person, age: number, months: number) {
  if (age < 15 || age > 75) return;
  const rng = sim.rng;
  const today = sim.clock.day;
  const r = sim.regions.get(p.regionId);
  const job = working(p) || p.study;
  let y = 0.004;
  if (!job && age >= 18 && p.lifeStage === 'ADULT') y *= 2.5;
  if (!p.housed) y *= 3;
  if (p.hungry >= 3) y *= 2;
  if (p.sex === 'M') y *= 2.2;
  y *= age < 25 ? 2 : age < 35 ? 1.3 : age < 50 ? 0.7 : 0.3;
  if (has(p, TRAIT.RECKLESS)) y *= 2.5;
  if (has(p, TRAIT.KIND)) y *= 0.3;
  if (has(p, TRAIT.LAZY)) y *= 1.3;
  if (has(p, TRAIT.AMBITIOUS) && p.cash > 0 && job) y *= 1.2;
  if (p.record) y *= 2;
  y *= 1.5 - 0.5 * govQ(r, AREA.POLICE);
  y *= 1 + 0.5 * (1 - hiringFactor(sim));
  if (!rng.chance(1 - Math.pow(1 - Math.min(0.5, y), months / 12))) return;
  // What: the better off commit fraud; the desperate steal.
  const rich = job && p.cash > 20000 && p.edu >= 2;
  const k = rich && rng.chance(0.6) ? 6 : rng.int(6) === 5 ? 7 : rng.int(6);
  const [what, take, prison, minM, maxM] = CRIMES[k];
  const e = econOf(sim, r);
  // A victim in town.
  const list = sim.localsIn(p.regionId);
  let victim: Person | undefined;
  for (let t = 0; t < 6 && list?.length; t++) {
    const q = list[rng.int(list.length)];
    if (q !== p && q.slot >= 0 && q.state !== 'MIGRATING' && q.householdId !== p.householdId) {
      victim = q;
      break;
    }
  }
  const amount = take * e.cost * (0.3 + rng.next() * 1.4);
  if (victim && amount > 0) {
    const got = Math.min(amount, Math.max(amount * 0.3, victim.cash));
    victim.cash -= got;
    p.cash += got;
    sim.reg.event(victim.id, today, EV.VICTIM, sim.reg.str(what));
  } else if (victim) sim.reg.event(victim.id, today, EV.VICTIM, sim.reg.str(what));
  sim.reg.event(p.id, today, EV.CRIME, sim.reg.str(what));
  if (r) govOf(sim, r).crimes++;
  if (sim.tally) sim.tally.crimes++;
  // Caught?
  if (!rng.chance(0.2 + 0.25 * govQ(r, AREA.POLICE))) return;
  p.record++;
  if (sim.tally) sim.tally.convictions++;
  if (!rng.chance(prison * (p.record > 1 ? 1.3 : 1))) {
    sim.reg.event(p.id, today, EV.CONVICTED, sim.reg.str(what));
    return;
  }
  const m = Math.round(minM + rng.next() * (maxM - minM) * (p.record > 1 ? 1.5 : 1));
  imprison(sim, p, m, what);
}

/** Off to prison for `months`: the job goes. */
function imprison(sim: Sim, p: Person, months: number, what: string) {
  const today = sim.clock.day;
  p.prisonUntil = today + Math.round(months * 30.44);
  sim.reg.event(p.id, today, EV.PRISON, sim.reg.str(`${months} month${months === 1 ? '' : 's'} for ${what}`));
  if (sim.tally) sim.tally.jailed++;
  if (p.workId != null) sim.setJob(p, null);
  if (p.schoolId != null) sim.setSchool(p, null);
  p.workPending = p.schoolPending = false;
  p.biz = 0;
  if (p.study) {
    p.study = 0;
    p.studyAt = 0;
  }
  if (sim.isFav(p.id)) sim.chron([p.id, ` goes to prison for ${what} (${months} months)`], true);
  sim.refreshAwake(p);
}

/** Out of prison when the time is served. */
export function prisonCheck(sim: Sim, p: Person): boolean {
  if (!p.prisonUntil) return false;
  if (sim.clock.day < p.prisonUntil) return true;
  p.prisonUntil = 0;
  sim.reg.event(p.id, sim.clock.day, EV.RELEASED, 0);
  p.searchCooldown = 0;
  sim.refreshAwake(p);
  return false;
}

/** A record makes hiring less likely (a factor on the odds of finding work). */
export const hireOdds = (p: Person) => (p.record ? 0.5 : 1);
