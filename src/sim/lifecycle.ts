/**
 * Life on the calendar: ageing and life stages, school and work, leaving home, pairing, births,
 * deaths and moving town. People in loaded towns are checked monthly and use real buildings;
 * dormant people elsewhere are checked every three months against their town's capacity.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { YEAR_DAYS } from './clock';
import { familyPool, firstName, pickPool, surnameFor } from './names';
import { annualMortality, stageFor, type Person } from './person';
import { EV, FLAG } from './registry';
import { arriveHousehold, beginMigration, chooseDestination, tryMigrate, WHY } from './migration';
import { bequeath, canAfford, career, econOf, healthRisk, inheritTalent, runBudget, startJob } from './economy';
import { joinBusiness, maybeFound } from './business';
import { crimeCheck, hireOdds, prisonCheck } from './crime';
import { healthCheck, noteDeath } from './health';
import { hiringFactor } from './market';
import { circle, MET } from './social';
import { socialLife } from './social';
import { chemistry, has, strain, TRAIT } from './traits';
import type { Sim } from './sim';

const L = CONFIG.life;
/** Chance of something with a yearly probability happening within `months`. */
export const per = (yearly: number, months: number) => 1 - Math.pow(1 - Math.min(0.999999, yearly), months / 12);
const monthlyToYearly = (m: number) => 1 - Math.pow(1 - m, 12);
/** Chance of dying within a check period (1, 3 or 6 months), by whole year of age. */
const DEATH = new Map([1, 3, 6, 12].map((months) => [months, Array.from({ length: 151 }, (_, a) => per(annualMortality(a), months))]));

/** Yearly chance an adult moves to another town without being pushed, by age and character. */
function moveRate(p: Person, age: number) {
  if (age < 18) return 0;
  const base = age < 25 ? 0.045 : age < 35 ? 0.035 : age < 45 ? 0.02 : age < 65 ? 0.011 : 0.007;
  return base * (has(p, TRAIT.ADVENTUROUS) ? 2.2 : has(p, TRAIT.HOMEBODY) ? 0.35 : 1);
}

/** Retirement age where someone lives. */
export const retireAt = (sim: Sim, p: Person) => econOf(sim, sim.regions.get(p.regionId)).rules.retire;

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
  p.lifeStage = stageFor(age, retireAt(sim, p));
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
  } else if (p.lifeStage === 'ADULT' && p.study) {
    // At college: a seat at the university (or, with none loaded nearby, one in town).
    if (p.workId != null) sim.setJob(p, null);
    if (p.schoolId != null && sim.buildings.get(p.schoolId)?.collegeCap) return;
    if (p.schoolId != null) sim.setSchool(p, null);
    const u = sim.findCollege(at[0], at[1]);
    if (u) sim.setSchool(p, u.id);
    else p.schoolPending = true;
  } else {
    if (p.schoolId != null) sim.setSchool(p, null);
    if (p.lifeStage === 'ADULT') {
      // Someone running a business from home works there.
      if (p.owns && p.workId == null) {
        const ob = sim.businesses.get(p.owns);
        if (ob && !ob.closed && ob.building == null && ob.region === p.regionId && p.biz === ob.id) {
          p.workPending = true;
          return;
        }
      }
      // Disabled people don't look for work; those with a record find it harder.
      if (p.workId == null && sim.clock.day >= p.searchCooldown && !(p.health & 2)) {
        const j = sim.rng.chance(Math.min(1, hireOdds(p) * hiringFactor(sim))) ? sim.findJob(at[0], at[1]) : null;
        if (j) {
          sim.setJob(p, j.id);
          p.unemployedMonths = 0;
          startJob(sim, p, j.sector);
          joinBusiness(sim, p);
          sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(sim.jobLabel(p, sim.buildingLabel(j.id))));
        } else p.searchCooldown = sim.clock.day + 45;
      }
    } else if (p.workId != null) sim.setJob(p, null);
  }
}

/**
 * Dormant people keep the job and school they had; newcomers to a town that isn't loaded are
 * given one there if the town has room (the exact building is picked when it loads).
 */
export function dormantAssignments(sim: Sim, p: Person, months = 3) {
  const age = p.ageYears(sim.clock.day);
  p.lifeStage = stageFor(age, retireAt(sim, p));
  const s = p.lifeStage;
  if (s === 'CHILD' || s === 'STUDENT') {
    if (p.workId != null) sim.setJob(p, null);
    p.workPending = false;
    if (p.schoolId == null) p.schoolPending = true;
    return;
  }
  if (s === 'ADULT' && p.study) {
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
  // Without a home, finding work is harder (but it's the way back to one).
  if (p.workId != null || p.workPending || p.health & 2 || (!p.housed && !sim.rng.chance(0.7))) return;
  const r = sim.regions.get(p.regionId);
  if (!r) return;
  // Jobs in the town and within commuting distance: the town's own, or a share of the area's.
  const room = r.jobCap - r.employed;
  // About 60% find work within three months (the odds scale with the time between checks).
  if ((room > 0 || sim.rng.chance(0.15)) && sim.rng.chance((1 - Math.pow(0.4, months / 3)) * hiringFactor(sim) * hireOdds(p))) {
    p.workPending = true;
    p.unemployedMonths = 0;
    r.employed++;
    startJob(sim, p, -1);
    joinBusiness(sim, p);
    const bz = p.biz ? sim.businesses.get(p.biz) : undefined;
    sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(sim.jobLabel(p, bz ? bz.name : `work in ${sim.label(r)}`)));
  }
}

export function lifeCheck(sim: Sim, p: Person, months: number) {
  if (p.slot < 0) return;
  if (p.state === 'MIGRATING') {
    // Someone on the move whose household isn't travelling any more (left behind by a move that
    // ended some other way) is back where they live; a trip off the map that should have ended, ends.
    const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
    if (!hh || !hh.migrating) {
      p.state = 'AT_HOME';
      p.migrationTargetRegion = null;
      p.path = null;
      sim.refreshAwake(p);
    } else if (!p.path && (hh.arriveAt == null || sim.now >= hh.arriveAt + 86400) && !sim.transit.includes(hh)) {
      arriveHousehold(sim, hh);
      return;
    } else return;
  }
  const rng = sim.rng;
  const today = sim.clock.day;
  const age = p.ageYears(today);

  const region = sim.regions.get(p.regionId);
  if (rng.next() < DEATH.get(months)![Math.min(150, age)] * healthRisk(sim, p, region)) {
    die(sim, p);
    return;
  }
  // In prison: life is on hold (a partner may not wait).
  if (prisonCheck(sim, p)) {
    if (p.partnerId != null && rng.chance(1 - Math.pow(1 - 0.15, months / 12))) {
      const q = sim.persons.get(p.partnerId);
      if (q && q.partnerId === p.id) split(sim, p, q, sim.reg.has(p.id, FLAG.MARRIED), p.householdId === q.householdId);
    }
    return;
  }
  healthCheck(sim, p, age, months);
  if (age >= 14) socialLife(sim, p, age, months);
  // Everyone counts towards the rates (per head); only those old enough offend.
  if (p.slot >= 0) crimeCheck(sim, p, age, months);
  if (p.prisonUntil) return;
  // Round birthdays from 100 on make the chronicle.
  if (age >= 100 && age % 5 === 0 && Math.floor((today - months * 30.4 - p.birthDay) / YEAR_DAYS) < age) sim.centenarian(p, age);

  const awake = p.aslot >= 0;
  if (age >= 18 && p.lifeStage !== 'RETIRED') {
    career(sim, p, age, months);
    maybeFound(sim, p, age, months);
  }
  if (awake) ensureAssignments(sim, p);
  else dormantAssignments(sim, p, months);
  // The household's budget, about monthly (whichever member comes up first).
  if (p.householdId != null) {
    const hh = sim.households.get(p.householdId);
    // Skipping years, half-yearly: each run covers all the months since.
    if (hh && today - hh.lastBudget >= (sim.isFast() ? 180 : 28)) {
      runBudget(sim, hh);
      if (p.slot < 0) return;
    }
  }

  // Homeless and dormant (left behind when their town unloaded): settle back in if there's room.
  if (!awake && !p.housed && p.householdId != null && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED')) {
    const r = sim.regions.get(p.regionId);
    const unit = movingUnit(sim, p);
    if (r && r.vacancy >= 1 && canAfford(sim, unit, r)) sim.moveUnitToRegion(unit, r.id);
  }

  const stage = p.lifeStage;
  if (stage !== 'ADULT' && stage !== 'RETIRED') return;

  // Each couple is looked at once, from her side: marrying, moving in, splitting up.
  if (p.sex === 'F' && p.partnerId != null) couple(sim, p, age, months);

  let pressured = !p.housed;
  // Living rough pushes people on much harder than being out of work, if they have the money to
  // start over somewhere; the broke mostly stay and look for work first.
  let push = pressured ? (canAfford(sim, [p], region, true) ? CONFIG.migration.pushMonthly : CONFIG.migration.jobPushMonthly) : 0;
  if (stage === 'ADULT') {
    // Out of work since the last look (a job lost just now counts from now).
    if (p.workId == null && !p.workPending && !p.study && !(p.health & 2)) {
      const lost = sim.reg.lastEvent(p.id, EV.LAID_OFF);
      p.unemployedMonths += today - lost < months * 30.4 ? Math.round((today - lost) / 30.4) : months;
    } else p.unemployedMonths = 0;
    // Past 40 nobody is pushed out of a parent's home any more: skip the lookup.
    const withParents = age < 40 && livingWithParents(sim, p);
    if (withParents) p.homePressure += months;
    else p.homePressure = 0;

    // Leave the parental home.
    if (withParents && rng.chance(per(monthlyToYearly(L.leaveHomeMonthly * (age >= 21 ? 1.5 : 0.5)), months))) leaveHome(sim, p);

    // Pairing (not straight after a break-up: most people take months before someone new).
    if (p.partnerId == null && age <= 55 && rng.chance(per(monthlyToYearly(L.pairChanceMonthly), months)) && !(today - lastSplit(sim, p.id) < 180)) tryPair(sim, p, age);

    // Children.
    if (p.sex === 'F' && p.partnerId != null && age >= 18 && age <= 44 && p.housed) {
      const partner = sim.persons.get(p.partnerId);
      if (partner && partner.householdId === p.householdId) {
        const kids = sim.reg.nKids[p.id];
        const fall = age > 38 ? 0.5 : 1;
        if (kids < L.maxChildren && rng.chance(per(L.fertility * fall * (1 - kids * 0.12), months))) birth(sim, p, partner);
      }
    }
    // Long out of work, or stuck at the parents' while able to afford a place of their own.
    const stuck = withParents && age >= 24 && p.homePressure >= 12 && canAfford(sim, [p], region);
    if (!pressured && ((p.unemployedMonths >= 6 && !(p.health & 2)) || stuck)) {
      pressured = true;
      push = CONFIG.migration.jobPushMonthly;
    }
  }
  if (p.slot >= 0) {
    // Partners decide together, so each of them counts half.
    const rate = moveRate(p, age) * (p.partnerId != null ? 0.5 : 1);
    if ((pressured && rng.chance(per(monthlyToYearly(push), months))) || rng.chance(per(rate, months))) {
      tryMigrate(sim, p, pressured);
    }
  }
}

function leaveHome(sim: Sim, p: Person) {
  const unit = movingUnit(sim, p);
  // A place of their own takes money: a deposit and pay that covers the rent.
  if (!canAfford(sim, unit, sim.regions.get(p.regionId))) return;
  if (p.aslot >= 0) {
    const home = sim.findHome(sim.homePos(p), L.homeRadius, undefined, p.regionId);
    if (!home) return;
    sim.moveUnitToHome(unit, home.id);
  } else {
    const r = sim.regions.get(p.regionId);
    if (!r || r.vacancy < 1) return;
    sim.moveUnitToRegion(unit, r.id);
  }
  for (const m of unit) sim.reg.event(m.id, sim.clock.day, EV.LEFT_HOME, m.regionId);
}

/** A living parent's household in the same town, to go back to. */
function parentsHome(sim: Sim, p: Person) {
  for (const id of [sim.reg.mother[p.id], sim.reg.father[p.id]]) {
    const q = id ? sim.persons.get(id) : undefined;
    if (q && q.householdId != null && q.housed && q.regionId === p.regionId && q.state !== 'MIGRATING') return sim.households.get(q.householdId);
  }
  return undefined;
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

/** Day of someone's latest break-up or divorce (NaN if none). */
function lastSplit(sim: Sim, id: number) {
  const a = sim.reg.lastEvent(id, EV.BROKE_UP), b = sim.reg.lastEvent(id, EV.DIVORCED);
  return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
}

/**
 * Exes: getting back together happens, but rarely: about one break-up in ten (three divorces in a
 * hundred) is ever followed by a try again, decided once for each couple, and never after a second
 * split. Returns whether each ex could be a partner again.
 */
function exesOf(sim: Sim, p: Person): Map<number, boolean> {
  const n = new Map<number, number>(), divorced = new Set<number>();
  for (const e of sim.reg.events(p.id))
    if (e.kind === EV.BROKE_UP || e.kind === EV.DIVORCED) {
      n.set(e.arg, (n.get(e.arg) ?? 0) + 1);
      if (e.kind === EV.DIVORCED) divorced.add(e.arg);
    }
  const out = new Map<number, boolean>();
  for (const [id, k] of n) {
    const a = Math.min(id, p.id), b = Math.max(id, p.id);
    const h = (Math.imul(a, 2654435761) ^ Math.imul(b, 40503)) >>> 0;
    out.set(id, k < 2 && h % 100 < (divorced.has(id) ? 3 : 10));
  }
  return out;
}

function tryPair(sim: Sim, p: Person, age: number) {
  const today = sim.clock.day;
  let best: Person | null = null, bestScore = Infinity, how: number = MET.TOWN;
  const ph = sim.homePos(p);
  const exes = exesOf(sim, p);
  // One of the few exes they could try again with, single and near: often, they do.
  for (const [id, ok] of exes) {
    const q = ok ? sim.persons.get(id) : undefined;
    if (!q || q.slot < 0 || q.partnerId != null || q.lifeStage !== 'ADULT' || q.state === 'MIGRATING' || q.prisonUntil > today) continue;
    if (today - lastSplit(sim, q.id) < 180 || !sim.rng.chance(0.5)) continue;
    const qh = sim.homePos(q);
    if (fastDist(ph[0], ph[1], qh[0], qh[1]) > 60000) continue;
    pair(sim, p, q);
    return;
  }
  // Most couples meet through people they know: friends, friends of friends, work, school.
  for (const c of circle(sim, p)) {
    const q = c.q;
    if (q === p || q.slot < 0 || q.sex === p.sex || q.partnerId != null || q.lifeStage !== 'ADULT' || q.state === 'MIGRATING' || q.prisonUntil > today) continue;
    const gap = Math.abs(q.ageYears(today) - age);
    if (gap > 10 || sim.reg.related(p.id, q.id) || exes.get(q.id) === false) continue;
    const qh = sim.homePos(q);
    const km = fastDist(ph[0], ph[1], qh[0], qh[1]) / 1000;
    if (km > 60) continue;
    const score = gap + km * 0.2 + chemistry(p, q) - 4;
    if (score < bestScore) {
      bestScore = score;
      best = q;
      how = c.how;
    }
  }
  const lists = sim.singlesNear(p.regionId);
  let total = 0;
  for (const l of lists) total += l.length;
  if (total < 2 && !best) return;
  for (let k = 0; k < (total < 2 ? 0 : best ? 12 : 40); k++) {
    let u = sim.rng.int(total);
    let q: Person | undefined;
    for (const l of lists) {
      if (u < l.length) {
        q = l[u];
        break;
      }
      u -= l.length;
    }
    if (!q || q === p || q.slot < 0 || q.sex === p.sex || q.partnerId != null || q.lifeStage !== 'ADULT' || q.state === 'MIGRATING' || q.prisonUntil > today) continue;
    const qa = q.ageYears(today);
    const gap = Math.abs(qa - age);
    if (gap > 8 || qa > 55 || sim.reg.related(p.id, q.id) || exes.get(q.id) === false) continue;
    const qh = sim.homePos(q);
    const km = fastDist(ph[0], ph[1], qh[0], qh[1]) / 1000;
    if (km > 25) continue;
    const score = gap + km * 0.3 + chemistry(p, q);
    if (score < bestScore) {
      bestScore = score;
      best = q;
      how = MET.TOWN;
    }
  }
  if (best) {
    pair(sim, p, best);
    sim.reg.event(p.id, today, EV.MET, how);
    sim.reg.event(best.id, today, EV.MET, how);
  }
}

export function pair(sim: Sim, a: Person, b: Person) {
  a.partnerId = b.id;
  b.partnerId = a.id;
  sim.reg.setPartners(a.id, b.id);
  const today = sim.clock.day;
  sim.reg.event(a.id, today, EV.PAIRED, b.id);
  sim.reg.event(b.id, today, EV.PAIRED, a.id);
  if (sim.tally) sim.tally.couples++;
  sim.onPaired(a, b);
  moveIn(sim, a, b);
}

/** A couple moves in together: into whoever has their own place, or a new home for both. */
function moveIn(sim: Sim, a: Person, b: Person) {
  const aOwn = a.housed && !livingWithParents(sim, a);
  const bOwn = b.housed && !livingWithParents(sim, b);
  // With an area limit, someone held in it never moves out to a partner: the partner comes to them.
  const ok = (from: Person, to: Person) => {
    const r = sim.regions.get(to.regionId);
    return !r || sim.moveOk(from.regionId, r);
  };
  let at = ok(b, a) ? a : b;
  if (aOwn || bOwn) {
    // Move in with whoever has their own place (the bigger household stays put).
    let host = aOwn ? a : b, guest = aOwn ? b : a;
    if (aOwn && bOwn) {
      const ha = sim.households.get(a.householdId!)!, hb = sim.households.get(b.householdId!)!;
      if (hb.members.size > ha.members.size) [host, guest] = [b, a];
    }
    if (!ok(guest, host) && (guest === a ? aOwn : bOwn) && ok(host, guest)) [host, guest] = [guest, host];
    if (ok(guest, host)) {
      const hh = sim.households.get(host.householdId!)!;
      for (const m of movingUnit(sim, guest)) {
        if (m === host) continue;
        sim.moveToHousehold(m, hh);
      }
      return;
    }
    // Held where they are: a new place together there.
    at = guest;
  }
  // Both live with parents (or are homeless): find a place together, if they can afford one.
  if (!canAfford(sim, [a, b], sim.regions.get(at.regionId))) return;
  if (at.aslot >= 0) {
    const home = sim.findHome(sim.homePos(at), L.homeRadius, undefined, at.regionId);
    if (home) sim.moveUnitToHome([a, b], home.id);
  } else {
    const r = sim.regions.get(at.regionId);
    if (r && r.vacancy >= 1) sim.moveUnitToRegion([a, b], r.id);
  }
}

export function birth(sim: Sim, mother: Person, father: Person) {
  const rng = sim.rng;
  const sex = rng.chance(0.51) ? 'M' : 'F';
  const hh = sim.households.get(mother.householdId!)!;
  const home = mother.homeId != null ? sim.buildings.get(mother.homeId) : undefined;
  // Married parents nearly always pass on his name (often hers already); unmarried ones mostly do.
  const married = sim.reg.has(mother.id, FLAG.MARRIED) && mother.partnerId === father.id;
  const last = surnameFor(rng.chance(married ? 0.97 : 0.75) ? father.last : mother.last, sex);
  const region = sim.regions.get(mother.regionId) ?? sim.regions.at(mother.x, mother.y);
  // Named in the family's tradition; failing that, the local one.
  const local = sim.nameMix(region);
  const pool = familyPool(rng, last, local) ?? familyPool(rng, mother.last, local) ?? pickPool(rng, local);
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
  inheritTalent(sim, baby, mother, father);
  baby.econInit = true;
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
    if (!t.oldestDeath || age > t.oldestDeath.age) t.oldestDeath = { id: p.id, name: p.name, age };
  }
  if (p.partnerId != null) {
    const q = sim.persons.get(p.partnerId);
    if (q && q.partnerId === p.id) {
      q.partnerId = null;
      sim.reg.set(q.id, FLAG.MARRIED, false);
    }
  }
  sim.reg.died(p.id, sim.clock.day, p.regionId);
  noteDeath(sim, p, age);
  sim.onDeath(p, age);
  p.state = 'DEAD';
  sim.removePerson(p);
  // Savings (and the proceeds of a home nobody else lives in) go to the family; debts die with them.
  bequeath(sim, p, p.cash);
}


/**
 * Share of wives who take the husband's family name, by the main naming tradition where they live. Spanish
 * and Latin American, Chinese, Korean, Vietnamese, Arab, Persian, Greek, Icelandic, Quebec,
 * Ethiopian and Somali women keep theirs; elsewhere most take it (in Japan the law asks for one).
 */
const TAKES_NAME: Record<string, number> = {
  es: 0.02, mx: 0.02, qc: 0.02, is: 0.02, gr: 0.05, ar: 0.02, ma: 0.05, fa: 0.02, cn: 0.02, kr: 0.01, vn: 0.02,
  id: 0.05, et: 0.02, so: 0.02, it: 0.25, pt: 0.5, br: 0.6, th: 0.6, pk: 0.5, bd: 0.5, gh: 0.6, sn: 0.5, cd: 0.5,
  af: 0.3, jp: 0.96, in: 0.75, tr: 0.9,
};

/** One couple's year (or months): moving in, marrying, splitting up. p is the woman. */
function couple(sim: Sim, p: Person, age: number, months: number) {
  const q = sim.persons.get(p.partnerId!);
  if (!q || q.partnerId !== p.id || p.state === 'MIGRATING' || q.state === 'MIGRATING' || q.prisonUntil > sim.clock.day) return;
  const reg = sim.reg, rng = sim.rng, today = sim.clock.day;
  const married = reg.has(p.id, FLAG.MARRIED);
  const since = reg.lastEvent(p.id, married ? EV.MARRIED : EV.PAIRED);
  const years = Number.isNaN(since) ? 20 : (today - since) / YEAR_DAYS;
  const together = p.householdId != null && p.householdId === q.householdId;
  const qa = q.ageYears(today);
  // Older couples rarely part.
  const calm = Math.min(age, qa) >= 50 ? 0.4 : 1;
  const end = (married ? L.divorce[years < 10 ? 0 : 1] : L.breakUp[together ? 0 : 1]) * strain(p, q);
  if (rng.chance(per(end * calm, months))) {
    split(sim, p, q, married, together);
    return;
  }
  if (!together) {
    // Living apart: they keep trying to find a place together.
    if (rng.chance(per(0.6, months))) moveIn(sim, p, q);
    return;
  }
  if (!married && age >= 18 && qa >= 18 && rng.chance(per(L.marry[years < 1 ? 0 : years < 5 ? 1 : 2], months))) marry(sim, p, q);
}

export function marry(sim: Sim, wife: Person, husband: Person) {
  const reg = sim.reg, today = sim.clock.day;
  reg.set(wife.id, FLAG.MARRIED, true);
  reg.set(husband.id, FLAG.MARRIED, true);
  reg.event(wife.id, today, EV.MARRIED, husband.id);
  reg.event(husband.id, today, EV.MARRIED, wife.id);
  // The custom of the place they live in (its main naming tradition) decides.
  const name = surnameFor(husband.last, 'F');
  const r = sim.regions.get(wife.regionId);
  const main = r ? sim.nameMix(r).reduce((a, b) => (b.w > a.w ? b : a), { pool: { id: '' }, w: -1 } as { pool: { id: string }; w: number }).pool.id : '';
  if (name !== wife.last && sim.rng.chance(TAKES_NAME[main] ?? 0.8)) setLast(sim, wife, name);
  if (sim.tally) sim.tally.weddings++;
  sim.onMarried(wife, husband);
}

export function setLast(sim: Sim, p: Person, last: string) {
  sim.reg.event(p.id, sim.clock.day, EV.NAME, sim.reg.str(p.last));
  sim.reg.rename(p.id, p.first, last);
  p.last = last;
}

/** A couple parts. Living together, one moves out (with children at home, usually him). */
export function split(sim: Sim, a: Person, b: Person, married: boolean, together: boolean) {
  const reg = sim.reg, rng = sim.rng, today = sim.clock.day;
  a.partnerId = null;
  b.partnerId = null;
  const kind = married ? EV.DIVORCED : EV.BROKE_UP;
  reg.event(a.id, today, kind, b.id);
  reg.event(b.id, today, kind, a.id);
  if (married) {
    reg.set(a.id, FLAG.MARRIED, false);
    reg.set(b.id, FLAG.MARRIED, false);
    reg.set(a.id, FLAG.DIVORCED, true);
    reg.set(b.id, FLAG.DIVORCED, true);
    // Some go back to the name they had before.
    for (const m of [a, b]) {
      if (!rng.chance(0.35)) continue;
      const before = reg.birthName(m.id);
      if (before !== m.last) setLast(sim, m, before);
    }
  }
  if (sim.tally) {
    if (married) sim.tally.divorces++;
    else sim.tally.breakUps++;
  }
  sim.onSplit(a, b, married);
  if (!together) return;
  const hh = sim.households.get(a.householdId!);
  let kids = false;
  if (hh) for (const id of hh.members) if (reg.isParentOf(a.id, id) || reg.isParentOf(b.id, id)) {
    const k = sim.persons.get(id);
    if (k && k.ageYears(today) < 18) kids = true;
  }
  const him = a.sex === 'M' ? a : b, her = him === a ? b : a;
  const leaver = rng.chance(kids ? 0.8 : 0.5) ? him : her;
  if (!canAfford(sim, [leaver], sim.regions.get(leaver.regionId))) {
    // No money for a place: back to the parents if they're around, else out.
    const home = parentsHome(sim, leaver);
    if (home) {
      sim.moveToHousehold(leaver, home);
      return;
    }
  } else if (leaver.aslot >= 0) {
    const home = sim.findHome(sim.homePos(leaver), L.homeRadius, undefined, leaver.regionId);
    if (home) {
      sim.moveUnitToHome([leaver], home.id);
      sim.ensureAssignments(leaver);
      return;
    }
  } else {
    const r = sim.regions.get(leaver.regionId);
    if (r && r.vacancy >= 1) {
      sim.moveUnitToRegion([leaver], r.id);
      return;
    }
  }
  // Nothing free in town: a fresh start somewhere else.
  const from = sim.regions.get(leaver.regionId);
  const to = from ? chooseDestination(sim, from, [leaver], true, WHY.FRESH) : null;
  if (to) beginMigration(sim, [leaver], to, undefined, 0, WHY.FRESH);
}
