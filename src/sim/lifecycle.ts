/**
 * Life on the calendar: ageing and life stages, school and job search, leaving home,
 * pairing, births and deaths. Each person is checked about once a sim month
 * (spread across the days of the month), independent of movement.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { firstName, pickPool, poolOf, surnameFor } from './names';
import { annualMortality, stageFor, type Person } from './person';
import { tryMigrate } from './migration';
import type { Sim } from './sim';

const L = CONFIG.life;
const monthly = (yearly: number) => 1 - Math.pow(1 - yearly, 1 / 12);
/** Monthly chance of dying, by whole year of age. */
const MONTHLY_DEATH = Array.from({ length: 151 }, (_, a) => monthly(annualMortality(a)));

export function livingWithParents(sim: Sim, p: Person): boolean {
  if (p.householdId == null) return false;
  const hh = sim.households.get(p.householdId);
  if (!hh) return false;
  return p.parentIds.some((id) => hh.members.has(id));
}

/** Give a person what their stage needs right now (school seat, job), if available. */
export function ensureAssignments(sim: Sim, p: Person) {
  const age = p.ageYears(sim.clock.day);
  p.lifeStage = stageFor(age);
  const home = p.homeId != null ? sim.buildings.get(p.homeId) : undefined;
  const at: [number, number] = home ? home.pos : [p.x, p.y];
  if (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT') {
    if (p.workId != null) sim.setJob(p, null);
    if (p.schoolId == null && sim.clock.day >= p.searchCooldown) {
      const s = sim.findSchool(at[0], at[1]);
      if (s) sim.setSchool(p, s.id);
      else p.searchCooldown = sim.clock.day + 90;
    }
  } else {
    if (p.schoolId != null) sim.setSchool(p, null);
    if (p.lifeStage === 'ADULT') {
      if (p.workId == null && sim.clock.day >= p.searchCooldown) {
        const j = sim.findJob(at[0], at[1]);
        if (j) {
          sim.setJob(p, j.id);
          p.unemployedMonths = 0;
        } else p.searchCooldown = sim.clock.day + 45;
      }
    } else if (p.workId != null) sim.setJob(p, null);
  }
}

export function monthlyCheck(sim: Sim, p: Person) {
  if (p.state === 'MIGRATING' || p.state === 'DEAD') return;
  const rng = sim.rng;
  const today = sim.clock.day;
  const age = p.ageYears(today);

  if (rng.next() < MONTHLY_DEATH[Math.min(150, age)]) {
    die(sim, p);
    return;
  }

  ensureAssignments(sim, p);
  if (p.lifeStage !== 'ADULT') return;

  if (p.workId == null) p.unemployedMonths++;
  const withParents = livingWithParents(sim, p);
  if (withParents) p.homePressure++;
  else p.homePressure = 0;

  // Leave the parental home.
  if (withParents && rng.chance(L.leaveHomeMonthly * (age >= 21 ? 1.5 : 0.5))) {
    const unit = movingUnit(sim, p);
    const home = sim.findHome(sim.homePos(p), L.homeRadius);
    if (home) sim.moveUnitToHome(unit, home.id);
  }

  // Pairing.
  if (p.partnerId == null && age <= 55 && rng.chance(L.pairChanceMonthly)) tryPair(sim, p, age);

  // Children.
  if (p.sex === 'F' && p.partnerId != null && age >= 18 && age <= 44) {
    const partner = sim.persons.get(p.partnerId);
    if (partner && partner.householdId === p.householdId && p.homeId != null) {
      const kids = p.childIds.length;
      const fall = age > 38 ? 0.5 : 1;
      if (kids < L.maxChildren && rng.chance(monthly(L.fertility * fall * (1 - kids * 0.12)))) birth(sim, p, partner);
    }
  }

  // Migration: pushed by homelessness, long unemployment or being stuck at home; or just restless.
  const pressured = p.homeId == null || p.unemployedMonths >= 6 || (withParents && age >= 24 && p.homePressure >= 12);
  if ((pressured && rng.chance(CONFIG.migration.pushMonthly)) || (age <= 35 && rng.chance(monthly(CONFIG.migration.baseRateYearly)))) {
    tryMigrate(sim, p, pressured);
  }
}

/** The people who move with p: p, a partner in the same household, and their young children there. */
export function movingUnit(sim: Sim, p: Person): Person[] {
  const unit = [p];
  const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
  if (!hh) return unit;
  const partner = p.partnerId != null ? sim.persons.get(p.partnerId) : undefined;
  if (partner && hh.members.has(partner.id) && partner.state !== 'MIGRATING') unit.push(partner);
  const today = sim.clock.day;
  for (const id of hh.members) {
    const k = sim.persons.get(id);
    if (!k || unit.includes(k) || k.ageYears(today) >= 18) continue;
    if (k.parentIds.includes(p.id) || (partner && k.parentIds.includes(partner.id))) unit.push(k);
  }
  return unit;
}

function related(a: Person, b: Person) {
  if (a.parentIds.includes(b.id) || b.parentIds.includes(a.id)) return true;
  return a.parentIds.some((id) => b.parentIds.includes(id));
}

function tryPair(sim: Sim, p: Person, age: number) {
  const today = sim.clock.day;
  const n = sim.alive.length;
  if (n < 2) return;
  let best: Person | null = null, bestScore = Infinity;
  const ph = sim.homePos(p);
  for (let k = 0; k < 50; k++) {
    const q = sim.alive[sim.rng.int(n)];
    if (q === p || q.sex === p.sex || q.partnerId != null || q.lifeStage !== 'ADULT' || q.state === 'MIGRATING') continue;
    const qa = q.ageYears(today);
    const gap = Math.abs(qa - age);
    if (gap > 8 || qa > 55 || related(p, q)) continue;
    const qh = sim.homePos(q);
    const km = fastDist(ph[0], ph[1], qh[0], qh[1]) / 1000;
    if (km > 25) continue;
    const score = gap + km * 0.3;
    if (score < bestScore) {
      bestScore = score;
      best = q;
    }
  }
  if (!best) return;
  pair(sim, p, best);
}

function pair(sim: Sim, a: Person, b: Person) {
  a.partnerId = b.id;
  b.partnerId = a.id;
  if (sim.tally) sim.tally.couples++;
  const aOwn = a.homeId != null && !livingWithParents(sim, a);
  const bOwn = b.homeId != null && !livingWithParents(sim, b);
  if (aOwn || bOwn) {
    // Move in with whoever has their own place (the bigger household stays put).
    let host = aOwn ? a : b, guest = aOwn ? b : a;
    if (aOwn && bOwn) {
      const ha = sim.households.get(a.householdId!)!, hb = sim.households.get(b.householdId!)!;
      if (hb.members.size > ha.members.size) [host, guest] = [b, a];
    }
    const hh = sim.households.get(host.householdId!)!;
    for (const m of movingUnit(sim, guest)) {
      if (m === host) continue;
      sim.moveToHousehold(m, hh);
    }
    return;
  }
  // Both live with parents (or are homeless): find a place together.
  const home = sim.findHome(sim.homePos(a), L.homeRadius);
  if (home) sim.moveUnitToHome([a, b], home.id);
}

function birth(sim: Sim, mother: Person, father: Person) {
  const rng = sim.rng;
  const sex = rng.chance(0.51) ? 'M' : 'F';
  const hh = sim.households.get(mother.householdId!)!;
  const home = mother.homeId != null ? sim.buildings.get(mother.homeId) : undefined;
  const last = surnameFor(rng.chance(0.7) ? father.last : mother.last, sex);
  const region = sim.regions.get(mother.regionId);
  // Named in the family's tradition; failing that, the local one.
  const pool = poolOf(last) ?? poolOf(mother.last) ?? pickPool(rng, sim.nameMix(region ?? sim.regions.at(mother.x, mother.y)));
  const baby = sim.createPerson({
    sex,
    birthDay: sim.clock.day,
    first: firstName(rng, sex, pool),
    last,
    household: hh,
    at: home ? home.id : null,
    pos: home ? home.pos : [mother.x, mother.y],
    regionId: mother.regionId,
  });
  baby.parentIds = [mother.id, father.id];
  mother.childIds.push(baby.id);
  father.childIds.push(baby.id);
  const r = sim.regions.get(mother.regionId);
  if (r) r.stats.births++;
  sim.yearBirths++;
  const t = sim.tally;
  if (t) {
    t.births++;
    const names = sex === 'M' ? t.boys : t.girls;
    names.set(baby.first, (names.get(baby.first) ?? 0) + 1);
  }
}

export function die(sim: Sim, p: Person) {
  const r = sim.regions.get(p.regionId);
  if (r) r.stats.deaths++;
  sim.yearDeaths++;
  const t = sim.tally;
  if (t) {
    const age = p.ageYears(sim.clock.day);
    t.deaths++;
    t.deathAgeSum += age;
    t.deathAgeN++;
    if (!t.oldestDeath || age > t.oldestDeath.age) t.oldestDeath = { name: p.name, age };
  }
  if (p.partnerId != null) {
    const q = sim.persons.get(p.partnerId);
    if (q && q.partnerId === p.id) q.partnerId = null;
  }
  sim.graveyard.set(p.id, {
    id: p.id,
    name: p.name,
    sex: p.sex,
    birthDay: p.birthDay,
    deathDay: sim.clock.day,
    parentIds: p.parentIds.slice(),
    childIds: p.childIds.slice(),
    partnerId: p.partnerId,
  });
  if (sim.graveyard.size > 150000) sim.graveyard.delete(sim.graveyard.keys().next().value!);
  p.state = 'DEAD';
  sim.removePerson(p);
}
