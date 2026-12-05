/**
 * Families from age/sex lists: plausible couples and children, given homes (real buildings in a
 * loaded town, or addresses to assign later elsewhere). Used for seeding and for converting the
 * population counts of saves from before everyone was an individual.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { ROLE } from '../shared/types';
import type { Region } from '../world/region';
import { YEAR_DAYS } from './clock';
import { familyName, firstName, pickPool, surnameFor } from './names';
import type { Person } from './person';
import type { Rng } from './rng';
import type { Sim } from './sim';

/** Layout of the old saves' population counts: [sex * 21 + 5-year age bin]. */
export const BINS = 21;

export interface Spec {
  age: number;
  sex: 'M' | 'F';
}

/** Expand population counts by sex and 5-year bin into households with plausible family links. */
export function familiesFromCohort(c: ArrayLike<number>, rng: Rng): Spec[][] {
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
 * Create the families in a region: in vacant homes nearest `near` when the region is loaded,
 * otherwise with addresses to be assigned when it loads. Adults come first in each family.
 */
export function placeFamilies(sim: Sim, region: Region, families: Spec[][], rng: Rng, near?: [number, number], flags = 0): Person[] {
  const vacant = region.detail
    ? region.buildingIds.map((id) => sim.buildings.get(id)!).filter((b) => b && b.has(ROLE.HOME) && b.homesFree > 0)
    : [];
  if (near) vacant.sort((a, b) => fastDist(near[0], near[1], a.cx, a.cy) - fastDist(near[0], near[1], b.cx, b.cy));
  else rng.shuffle(vacant);
  let vi = 0;
  const created: Person[] = [];
  const today = sim.clock.day;
  for (const f of families) {
    while (vi < vacant.length && vacant[vi].homesFree <= 0) vi++;
    const home = vi < vacant.length ? vacant[vi] : null;
    const hh = sim.newHousehold();
    if (home) sim.setHome(hh, home.id);
    else if (!region.detail) sim.placeHousehold(hh, region.id, null);
    const pool = pickPool(rng, sim.nameMix(region));
    const last = familyName(rng, pool);
    const adults: Person[] = [];
    const spot = home ? home.pos : !region.detail ? sim.spotIn(region) : near ?? region.center;
    for (const s of f) {
      let mother = 0, father = 0;
      if (s.age < 18)
        for (const a of adults) {
          if (a.ageYears(today) - s.age < 16) continue;
          if (a.sex === 'F' && !mother) mother = a.id;
          if (a.sex === 'M' && !father) father = a.id;
        }
      const p = sim.createPerson({
        sex: s.sex,
        birthDay: today - s.age * YEAR_DAYS - rng.int(YEAR_DAYS),
        first: firstName(rng, s.sex, pool),
        last: surnameFor(last, s.sex),
        household: hh,
        at: home ? home.id : null,
        pos: spot,
        regionId: region.id,
        mother,
        father,
        flags,
      });
      if (s.age >= 18 && adults.length < 2) adults.push(p);
      created.push(p);
    }
    if (adults.length === 2 && adults[0].sex !== adults[1].sex) {
      adults[0].partnerId = adults[1].id;
      adults[1].partnerId = adults[0].id;
      sim.reg.setPartners(adults[0].id, adults[1].id);
    }
  }
  for (const p of created) sim.ensureAssignments(p);
  return created;
}
