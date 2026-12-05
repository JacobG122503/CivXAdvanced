/**
 * Life on the calendar: ageing and life stages, school and work, leaving home, pairing, births,
 * deaths and moving town. People in loaded towns are checked monthly and use real buildings;
 * dormant people elsewhere are checked every three months against their town's capacity.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { YEAR_DAYS } from './clock';
import { firstName, pickPool, poolOf, surnameFor } from './names';
import { annualMortality, stageFor, type Person } from './person';
import { EV } from './registry';
import { tryMigrate } from './migration';
import type { Sim } from './sim';

const L = CONFIG.life;
/** Chance of something with a yearly probability happening within `months`. */
export const per = (yearly: number, months: number) => 1 - Math.pow(1 - Math.min(0.999999, yearly), months / 12);
const monthlyToYearly = (m: number) => 1 - Math.pow(1 - m, 12);
/** Chance of dying within a check period (1, 3 or 6 months), by whole year of age. */
const DEATH = new Map([1, 3, 6].map((months) => [months, Array.from({ length: 151 }, (_, a) => per(annualMortality(a), months))]));

/** Yearly chance an adult moves to another town without being pushed, by age. */
function moveRate(age: number) {
  if (age < 18) return 0;
  if (age < 25) return 0.045;
  if (age < 35) return 0.035;
  if (age < 45) return 0.02;
  if (age < 65) return 0.011;
  return 0.007;
}

export function livingWithParents(sim: Sim, p: Person): boolean {
  if (p.householdId == null) return false;
  const hh = sim.households.get(p.householdId);
  if (!hh) return false;
  const m = sim.reg.mother[p.id], f = sim.reg.father[p.id];
  return (m !== 0 && hh.members.has(m)) || (f !== 0 && hh.members.has(f));
}

/** Give an awake person what their stage needs right now (school seat, job), if available. */
export function ensureAssignments(sim: Sim, p: Person) {
  if (p.aslot < 0) return dormantAssignments(sim, p);
  const age = p.ageYears(sim.clock.day);
  p.lifeStage = stageFor(age);
  p.workPending = p.schoolPending = false;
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
          sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(sim.buildingLabel(j.id)));
        } else p.searchCooldown = sim.clock.day + 45;
      }
    } else if (p.workId != null) sim.setJob(p, null);
  }
}

/**
 * Dormant people keep the job and school they had; newcomers to a town that isn't loaded are
 * given one there if the town has room (the exact building is picked when it loads).
 */
export function dormantAssignments(sim: Sim, p: Person) {
  const age = p.ageYears(sim.clock.day);
  p.lifeStage = stageFor(age);
  const s = p.lifeStage;
  if (s === 'CHILD' || s === 'STUDENT') {
    if (p.workId != null) sim.setJob(p, null);
    p.workPending = false;
    if (p.schoolId == null) p.schoolPending = true;
    return;
  }
  if (p.schoolId != null) sim.setSchool(p, null);
  p.schoolPending = false;
  if (s !== 'ADULT') {
    if (p.workId != null) sim.setJob(p, null);
    p.workPending = false;
    return;
  }
  if (p.workId != null || p.workPending || !p.housed) return;
  const r = sim.regions.get(p.regionId);
  if (!r) return;
  // Jobs in the town and within commuting distance: the town's own, or a share of the area's.
  const room = r.jobCap - r.employed;
  if ((room > 0 || sim.rng.chance(0.15)) && sim.rng.chance(0.6)) {
    p.workPending = true;
    p.unemployedMonths = 0;
    r.employed++;
    sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(`work in ${sim.label(r)}`));
  }
}

export function lifeCheck(sim: Sim, p: Person, months: number) {
  if (p.state === 'MIGRATING' || p.slot < 0) return;
  const rng = sim.rng;
  const today = sim.clock.day;
  const age = p.ageYears(today);

  if (rng.next() < DEATH.get(months)![Math.min(150, age)]) {
    die(sim, p);
    return;
  }
  // Round birthdays from 100 on make the chronicle.
  if (age >= 100 && age % 5 === 0 && Math.floor((today - months * 30.4 - p.birthDay) / YEAR_DAYS) < age) sim.centenarian(p, age);

  const awake = p.aslot >= 0;
  if (awake) ensureAssignments(sim, p);
  else dormantAssignments(sim, p);

  // Homeless and dormant (left behind when their town unloaded): settle back in if there's room.
  if (!awake && !p.housed && p.householdId != null && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED')) {
    const r = sim.regions.get(p.regionId);
    if (r && r.vacancy >= 1) sim.moveUnitToRegion(movingUnit(sim, p), r.id);
  }

  const stage = p.lifeStage;
  if (stage !== 'ADULT' && stage !== 'RETIRED') return;

  let pressured = !p.housed;
  if (stage === 'ADULT') {
    if (p.workId == null && !p.workPending) p.unemployedMonths += months;
    else p.unemployedMonths = 0;
    // Past 40 nobody is pushed out of a parent's home any more: skip the lookup.
    const withParents = age < 40 && livingWithParents(sim, p);
    if (withParents) p.homePressure += months;
    else p.homePressure = 0;

    // Leave the parental home.
    if (withParents && rng.chance(per(monthlyToYearly(L.leaveHomeMonthly * (age >= 21 ? 1.5 : 0.5)), months))) leaveHome(sim, p);

    // Pairing.
    if (p.partnerId == null && age <= 55 && rng.chance(per(monthlyToYearly(L.pairChanceMonthly), months))) tryPair(sim, p, age);

    // Children.
    if (p.sex === 'F' && p.partnerId != null && age >= 18 && age <= 44 && p.housed) {
      const partner = sim.persons.get(p.partnerId);
      if (partner && partner.householdId === p.householdId) {
        const kids = sim.reg.nKids[p.id];
        const fall = age > 38 ? 0.5 : 1;
        if (kids < L.maxChildren && rng.chance(per(L.fertility * fall * (1 - kids * 0.12), months))) birth(sim, p, partner);
      }
    }
    pressured ||= p.unemployedMonths >= 6 || (withParents && age >= 24 && p.homePressure >= 12);
  }
  if (p.slot >= 0) {
    // Partners decide together, so each of them counts half.
    const rate = moveRate(age) * (p.partnerId != null ? 0.5 : 1);
    if ((pressured && rng.chance(per(monthlyToYearly(CONFIG.migration.pushMonthly), months))) || rng.chance(per(rate, months))) {
      tryMigrate(sim, p, pressured);
    }
  }
}

function leaveHome(sim: Sim, p: Person) {
  const unit = movingUnit(sim, p);
  if (p.aslot >= 0) {
    const home = sim.findHome(sim.homePos(p), L.homeRadius);
    if (!home) return;
    sim.moveUnitToHome(unit, home.id);
  } else {
    const r = sim.regions.get(p.regionId);
    if (!r || r.vacancy < 1) return;
    sim.moveUnitToRegion(unit, r.id);
  }
  for (const m of unit) sim.reg.event(m.id, sim.clock.day, EV.LEFT_HOME, m.regionId);
}

/** The people who move with p: p, a partner in the same household, and their young children there. */
export function movingUnit(sim: Sim, p: Person): Person[] {
  const unit = [p];
  const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
  if (!hh) return unit;
  const partner = p.partnerId != null ? sim.persons.get(p.partnerId) : undefined;
  if (partner && hh.members.has(partner.id) && partner.state !== 'MIGRATING') unit.push(partner);
  const today = sim.clock.day;
  const reg = sim.reg;
  for (const id of hh.members) {
    const k = sim.persons.get(id);
    if (!k || unit.includes(k) || k.ageYears(today) >= 18) continue;
    if (reg.isParentOf(p.id, k.id) || (partner && reg.isParentOf(partner.id, k.id))) unit.push(k);
  }
  return unit;
}

function tryPair(sim: Sim, p: Person, age: number) {
  const today = sim.clock.day;
  const lists = sim.singlesNear(p.regionId);
  let total = 0;
  for (const l of lists) total += l.length;
  if (total < 2) return;
  let best: Person | null = null, bestScore = Infinity;
  const ph = sim.homePos(p);
  for (let k = 0; k < 40; k++) {
    let u = sim.rng.int(total);
    let q: Person | undefined;
    for (const l of lists) {
      if (u < l.length) {
        q = l[u];
        break;
      }
      u -= l.length;
    }
    if (!q || q === p || q.slot < 0 || q.sex === p.sex || q.partnerId != null || q.lifeStage !== 'ADULT' || q.state === 'MIGRATING') continue;
    const qa = q.ageYears(today);
    const gap = Math.abs(qa - age);
    if (gap > 8 || qa > 55 || sim.reg.related(p.id, q.id)) continue;
    const qh = sim.homePos(q);
    const km = fastDist(ph[0], ph[1], qh[0], qh[1]) / 1000;
    if (km > 25) continue;
    const score = gap + km * 0.3;
    if (score < bestScore) {
      bestScore = score;
      best = q;
    }
  }
  if (best) pair(sim, p, best);
}

function pair(sim: Sim, a: Person, b: Person) {
  a.partnerId = b.id;
  b.partnerId = a.id;
  sim.reg.setPartners(a.id, b.id);
  const today = sim.clock.day;
  sim.reg.event(a.id, today, EV.PAIRED, b.id);
  sim.reg.event(b.id, today, EV.PAIRED, a.id);
  if (sim.tally) sim.tally.couples++;
  sim.onPaired(a, b);
  const aOwn = a.housed && !livingWithParents(sim, a);
  const bOwn = b.housed && !livingWithParents(sim, b);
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
  if (a.aslot >= 0) {
    const home = sim.findHome(sim.homePos(a), L.homeRadius);
    if (home) sim.moveUnitToHome([a, b], home.id);
  } else {
    const r = sim.regions.get(a.regionId);
    if (r && r.vacancy >= 1) sim.moveUnitToRegion([a, b], r.id);
  }
}

function birth(sim: Sim, mother: Person, father: Person) {
  const rng = sim.rng;
  const sex = rng.chance(0.51) ? 'M' : 'F';
  const hh = sim.households.get(mother.householdId!)!;
  const home = mother.homeId != null ? sim.buildings.get(mother.homeId) : undefined;
  const last = surnameFor(rng.chance(0.7) ? father.last : mother.last, sex);
  const region = sim.regions.get(mother.regionId) ?? sim.regions.at(mother.x, mother.y);
  // Named in the family's tradition; failing that, the local one.
  const pool = poolOf(last) ?? poolOf(mother.last) ?? pickPool(rng, sim.nameMix(region));
  const baby = sim.createPerson({
    sex,
    birthDay: sim.clock.day,
    first: firstName(rng, sex, pool),
    last,
    household: hh,
    at: home ? home.id : null,
    pos: home ? home.pos : [mother.x, mother.y],
    regionId: mother.regionId,
    mother: mother.id,
    father: father.id,
  });
  region.stats.births++;
  sim.yearBirths++;
  sim.totalBirths++;
  const t = sim.tally;
  if (t) {
    t.births++;
    const names = sex === 'M' ? t.boys : t.girls;
    names.set(baby.first, (names.get(baby.first) ?? 0) + 1);
  }
  const yearNames = sex === 'M' ? sim.babyBoys : sim.babyGirls;
  yearNames.set(baby.first, (yearNames.get(baby.first) ?? 0) + 1);
  sim.onBirth(baby, mother, father);
}

export function die(sim: Sim, p: Person) {
  const r = sim.regions.get(p.regionId);
  if (r) r.stats.deaths++;
  sim.yearDeaths++;
  sim.totalDeaths++;
  const age = p.ageYears(sim.clock.day);
  const t = sim.tally;
  if (t) {
    t.deaths++;
    t.deathAgeSum += age;
    t.deathAgeN++;
    if (!t.oldestDeath || age > t.oldestDeath.age) t.oldestDeath = { name: p.name, age };
  }
  if (p.partnerId != null) {
    const q = sim.persons.get(p.partnerId);
    if (q && q.partnerId === p.id) q.partnerId = null;
  }
  sim.reg.died(p.id, sim.clock.day, p.regionId);
  sim.onDeath(p, age);
  p.state = 'DEAD';
  sim.removePerson(p);
}

