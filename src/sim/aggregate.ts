/**
 * Aggregate cohort model for regions without individuals: population by sex and 5-year age bin,
 * advanced once a year with cheap binomial math (deaths, ageing, births, migration).
 * Plus hydration (cohort -> concrete people in real homes) and dehydration (people -> cohort).
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { ROLE } from '../shared/types';
import type { Region } from '../world/region';
import { YEAR_DAYS } from './clock';
import type { Household } from './household';
import { familyName, firstName, pickPool, surnameFor } from './names';
import { annualMortality, type Person } from './person';
import { Rng } from './rng';
import type { Sim } from './sim';

export const BINS = 21;
export const COHORT_SIZE = BINS * 2;
export const binOf = (age: number) => Math.min(BINS - 1, Math.floor(age / 5));
export const cidx = (sex: 'M' | 'F', bin: number) => (sex === 'M' ? 0 : BINS) + bin;

export function cohortPop(c: Int32Array): number {
  let n = 0;
  for (let i = 0; i < c.length; i++) n += c[i];
  return n;
}

/**
 * Add a cohort to life-stage counts (infant 0-4, child 5-11, student 12-17, adult 18-64, retired),
 * splitting the 5-year bins that straddle a boundary. Returns the sum of ages, for averages.
 */
export function addCohortStages(c: Int32Array, stages: number[]): number {
  let ageSum = 0;
  for (let s = 0; s < 2; s++)
    for (let b = 0; b < BINS; b++) {
      const n = c[s * BINS + b];
      if (!n) continue;
      ageSum += n * (b * 5 + 2.5);
      if (b === 0) stages[0] += n;
      else if (b === 1) stages[1] += n;
      else if (b === 2) {
        stages[1] += n * 0.4;
        stages[2] += n * 0.6;
      } else if (b === 3) {
        stages[2] += n * 0.6;
        stages[3] += n * 0.4;
      } else if (b <= 12) stages[3] += n;
      else stages[4] += n;
    }
  return ageSum;
}

/** Adults 18+ in a cohort (bin 3 holds ages 15-19, of which 18 and 19 count). */
export function cohortAdults(c: Int32Array): number {
  let n = 0;
  for (let s = 0; s < 2; s++) {
    n += Math.round(c[s * BINS + 3] * 0.4);
    for (let b = 4; b < BINS; b++) n += c[s * BINS + b];
  }
  return n;
}

function workingAge(c: Int32Array): number {
  let n = 0;
  for (let s = 0; s < 2; s++) {
    n += Math.round(c[s * BINS + 3] * 0.4);
    for (let b = 4; b <= 12; b++) n += c[s * BINS + b];
  }
  return n;
}

/** Population of a region whatever its state (cohort, or individuals while ACTIVE). */
export function regionPop(r: Region): number {
  return r.state === 'ACTIVE' ? r.residents + cohortPop(r.cohort) : cohortPop(r.cohort);
}

/** Free homes (households) a region can still take. */
export function homeVacancy(r: Region): number {
  if (r.state === 'ACTIVE' && r.detail) return r.homeCap - r.occHomes;
  return r.homeCap - r.households;
}

/**
 * One aggregate year for one region. Emigrants are returned as a packet (a cohort-shaped array)
 * for the migration engine to distribute.
 */
export function stepAggregate(sim: Sim, r: Region, rng: Rng): Int32Array | null {
  const c = r.cohort;
  const pop0 = cohortPop(c);
  if (pop0 === 0) return null;

  // Deaths.
  let deaths = 0;
  for (let s = 0; s < 2; s++)
    for (let b = 0; b < BINS; b++) {
      const i = s * BINS + b;
      const d = rng.binomial(c[i], annualMortality(b * 5 + 2.5));
      c[i] -= d;
      deaths += d;
    }

  // Ageing: a fifth of each 5-year bin moves up a bin each year.
  for (let s = 0; s < 2; s++)
    for (let b = BINS - 2; b >= 0; b--) {
      const i = s * BINS + b;
      const m = rng.binomial(c[i], 0.2);
      c[i] -= m;
      c[i + 1] += m;
    }

  // Births to women 20-44 (+ a share of 15-19), damped when homes run out.
  let women = Math.round(c[BINS + 3] * 0.3);
  for (let b = 4; b <= 8; b++) women += c[BINS + b];
  const adults = cohortAdults(c);
  const households = Math.max(1, Math.round(adults / 1.85));
  const homeRoom = r.homeCap > 0 ? (r.homeCap - households) / r.homeCap : 0;
  const housing = Math.max(0.25, Math.min(1, 0.4 + homeRoom * 3));
  const births = rng.poisson(women * CONFIG.life.fertility * 0.6 * housing);
  const boys = rng.binomial(births, 0.51);
  c[cidx('M', 0)] += boys;
  c[cidx('F', 0)] += births - boys;
  r.households = Math.max(0, Math.round(cohortAdults(c) / 1.85));

  r.stats.births += births;
  r.stats.deaths += deaths;
  sim.yearBirths += births;
  sim.yearDeaths += deaths;
  if (sim.tally) {
    sim.tally.births += births;
    sim.tally.deaths += deaths;
  }

  // Push: overflowing homes, missing jobs, and a little restlessness among the young.
  const overflowHH = Math.max(0, r.households - r.homeCap);
  const jobless = Math.max(0, workingAge(c) - r.jobCap);
  let young = 0;
  for (let s = 0; s < 2; s++) for (let b = 4; b <= 6; b++) young += c[s * BINS + b];
  let leavers = Math.round(overflowHH * 1.85 + jobless * 0.25) + rng.binomial(young, CONFIG.migration.baseRateYearly);
  leavers = Math.min(leavers, Math.round(adults * 0.35));
  if (leavers <= 0) return null;
  return takeMigrants(c, leavers, rng);
}

/** Remove about `adultsOut` adults (mostly 20-39) plus a proportional share of children. */
export function takeMigrants(c: Int32Array, adultsOut: number, rng: Rng): Int32Array {
  const packet = new Int32Array(COHORT_SIZE);
  const weights = [0, 0, 0, 0.3, 1.2, 1.4, 1.1, 0.8, 0.5, 0.35, 0.25, 0.2, 0.15, 0.1, 0.1, 0.05, 0.03, 0.02, 0.01, 0, 0];
  let wsum = 0;
  for (let s = 0; s < 2; s++) for (let b = 0; b < BINS; b++) wsum += c[s * BINS + b] * weights[b];
  if (wsum <= 0) return packet;
  let taken = 0;
  for (let s = 0; s < 2; s++)
    for (let b = 3; b < BINS; b++) {
      const i = s * BINS + b;
      const k = Math.min(c[i], rng.binomial(c[i], Math.min(1, (adultsOut * weights[b]) / wsum)));
      c[i] -= k;
      packet[i] += k;
      taken += k;
    }
  // Children travel with their parents: about 0.45 child per adult leaver.
  let kids = 0;
  for (let s = 0; s < 2; s++) for (let b = 0; b < 3; b++) kids += c[s * BINS + b];
  const kidShare = kids > 0 ? Math.min(1, (taken * 0.45) / kids) : 0;
  for (let s = 0; s < 2; s++)
    for (let b = 0; b < 3; b++) {
      const i = s * BINS + b;
      const k = rng.binomial(c[i], kidShare);
      c[i] -= k;
      packet[i] += k;
    }
  return packet;
}

export function addPacket(c: Int32Array, p: Int32Array) {
  for (let i = 0; i < c.length; i++) c[i] += p[i];
}

/** Split a packet into `n` random parts with the given weights. */
export function splitPacket(p: Int32Array, weights: number[], rng: Rng): Int32Array[] {
  const parts = weights.map(() => new Int32Array(COHORT_SIZE));
  const total = weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < p.length; i++) {
    let left = p[i], wleft = total;
    for (let k = 0; k < weights.length && left > 0; k++) {
      const take = k === weights.length - 1 ? left : rng.binomial(left, weights[k] / wleft);
      parts[k][i] += take;
      left -= take;
      wleft -= weights[k];
    }
  }
  return parts;
}

// ---------- hydration / dehydration ----------

interface Spec {
  age: number;
  sex: 'M' | 'F';
}

/** Expand a cohort into concrete households of people with plausible ages and family links. */
export function familiesFromCohort(c: Int32Array, rng: Rng): Spec[][] {
  const adults: Spec[] = [], kids: Spec[] = [];
  for (let s = 0; s < 2; s++)
    for (let b = 0; b < BINS; b++) {
      const n = c[s * BINS + b];
      for (let k = 0; k < n; k++) {
        const age = b * 5 + rng.int(5);
        const spec: Spec = { age, sex: s === 0 ? 'M' : 'F' };
        (age >= 18 ? adults : kids).push(spec);
      }
    }
  rng.shuffle(adults);
  const men = adults.filter((a) => a.sex === 'M').sort((a, b) => a.age - b.age);
  const usedMen = new Set<Spec>();
  const families: Spec[][] = [];
  for (const w of adults) {
    if (w.sex !== 'F') continue;
    let partner: Spec | null = null;
    if (w.age >= 20 && rng.chance(0.68)) {
      let bestD = 9;
      for (const m of men) {
        if (usedMen.has(m)) continue;
        const d = Math.abs(m.age - w.age - 2);
        if (d < bestD) {
          bestD = d;
          partner = m;
        }
      }
    }
    if (partner) {
      usedMen.add(partner);
      families.push([partner, w]);
    } else families.push([w]);
  }
  for (const m of men) if (!usedMen.has(m)) families.push([m]);

  // Children join a household whose eldest woman (or man) could be their parent.
  kids.sort((a, b) => b.age - a.age);
  for (const k of kids) {
    let best: Spec[] | null = null, bestScore = Infinity;
    for (let tries = 0; tries < 60 && families.length; tries++) {
      const f = families[rng.int(families.length)];
      const parent = f.find((a) => a.sex === 'F') ?? f[0];
      if (parent.age < 18) continue;
      const gap = parent.age - k.age;
      if (gap < 18 || gap > 46) continue;
      const nKids = f.length - f.filter((a) => a.age >= 18).length;
      if (nKids >= CONFIG.life.maxChildren) continue;
      const score = Math.abs(gap - 29) + (f.length === 1 ? 6 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    if (best) best.push(k);
    else families.push([k]);
  }
  return families;
}

/**
 * Place families into vacant homes near `near` (or anywhere in the region), creating people.
 * Returns the people created; the homeless are placed at `near`.
 */
export function placeFamilies(sim: Sim, region: Region, families: Spec[][], rng: Rng, near?: [number, number]): Person[] {
  const vacant = region.buildingIds
    .map((id) => sim.buildings.get(id)!)
    .filter((b) => b && b.has(ROLE.HOME) && b.homesFree > 0);
  if (near) vacant.sort((a, b) => fastDist(near[0], near[1], a.cx, a.cy) - fastDist(near[0], near[1], b.cx, b.cy));
  else rng.shuffle(vacant);
  let vi = 0;
  const created: Person[] = [];
  const today = sim.clock.day;
  for (const f of families) {
    while (vi < vacant.length && vacant[vi].homesFree <= 0) vi++;
    const home = vi < vacant.length ? vacant[vi] : null;
    const hh: Household = sim.newHousehold();
    if (home) sim.setHome(hh, home.id);
    const pool = pickPool(rng, sim.nameMix(region));
    const last = familyName(rng, pool);
    const adults: Person[] = [];
    const members: Person[] = [];
    for (const s of f) {
      const p = sim.createPerson({
        sex: s.sex,
        birthDay: today - s.age * YEAR_DAYS - rng.int(YEAR_DAYS),
        first: firstName(rng, s.sex, pool),
        last: surnameFor(last, s.sex),
        household: hh,
        at: home ? home.id : null,
        pos: home ? home.pos : near ?? region.center,
        regionId: region.id,
      });
      members.push(p);
      if (s.age >= 18 && adults.length < 2 && (adults.length === 0 || members.length === 2)) adults.push(p);
      created.push(p);
    }
    if (adults.length === 2) {
      adults[0].partnerId = adults[1].id;
      adults[1].partnerId = adults[0].id;
    }
    for (const p of members) {
      if (adults.includes(p) || p.ageYears(today) >= 18) continue;
      for (const a of adults) {
        if (a.ageYears(today) - p.ageYears(today) < 16) continue;
        p.parentIds.push(a.id);
        a.childIds.push(p.id);
      }
    }
  }
  for (const p of created) sim.ensureAssignments(p);
  return created;
}

/** AGGREGATE -> ACTIVE: turn the region's cohort into people living in its real homes. */
export function hydrate(sim: Sim, region: Region): Person[] {
  const n = cohortPop(region.cohort);
  if (n === 0) return [];
  const rng = Rng.fromHash(CONFIG.seed, region.id, n, sim.clock.day);
  const families = familiesFromCohort(region.cohort, rng);
  const people = placeFamilies(sim, region, families, rng);
  region.cohort.fill(0);
  region.households = 0;
  return people;
}

/** ACTIVE -> AGGREGATE: collapse a person into the region's cohort counts. */
export function addPersonToCohort(region: Region, p: Person, today: number) {
  region.cohort[cidx(p.sex, binOf(p.ageYears(today)))]++;
}
