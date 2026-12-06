/**
 * Businesses: every shop, office, workshop, farm and restaurant belongs to someone. A business
 * has an owner, staff, money in the bank and a year's accounts: what comes in follows its payroll,
 * how much the town wants what it sells, the economy and the owner's knack; what's left after pay,
 * costs and tax goes to the owner. Losing money, it lays people off; deep in debt, it goes bust
 * and everyone loses their job. When the owner dies it passes to their eldest child (a family
 * business, generation after generation) or is sold to someone in town.
 *
 * Schools, universities and government offices (and hospitals where care is free) are public:
 * the town or the state employs their staff.
 */
import { SECTOR } from '../shared/types';
import { YEAR_DAYS } from './clock';
import { econOf, JOBS, OWNER_JOB, working, wageFor } from './economy';
import type { Person } from './person';
import { EV } from './registry';
import { has, TRAIT } from './traits';
import { hiringFactor } from './market';
import type { Region } from '../world/region';
import type { Sim } from './sim';

export interface Business {
  id: number;
  name: string;
  /** Owner (person id; 0 = shareholders) and who started it. */
  owner: number;
  founder: number;
  sector: number;
  region: number;
  /** Its building on the map, if it has one (null until its town loads). */
  building: number | null;
  /** Sim day it opened; generations of the family that has run it. */
  founded: number;
  gen: number;
  cash: number;
  /** Last count: staff and their yearly pay; last year's takings, profit and what the owner drew. */
  staff: number;
  wages: number;
  revenue: number;
  profit: number;
  drawn: number;
  /** Share of staff to let go this year (0 = none). */
  fire: number;
  /** How well it's run and placed, beyond the owner (drifts). */
  luck: number;
  /** Years in the red in a row; years without staff. */
  red: number;
  idle: number;
  closed: boolean;
}

/** Usual staff of a business, by sector. */
const SIZE = [10, 4, 14, 8, 6, 18, 25, 22, 40, 200, 50, 18, 18, 9];

const NOUNS: string[][] = [
  ['Services', 'Trading', 'Supplies'],
  ['Farm', 'Dairy', 'Orchard', 'Market Garden', 'Farms'],
  ['Grocery', 'Bakery', 'Butcher', 'Deli', 'Market', 'Greengrocer'],
  ['Café', 'Kitchen', 'Bistro', 'Diner', 'Grill', 'Pizzeria', 'Noodle Bar', 'Tavern'],
  ['Hardware', 'Books', 'Fashion', 'Garage', 'Florist', 'Electronics', 'Furniture', 'Shoes', 'Toys'],
  ['Consulting', 'Accountants', 'Law', 'Software', 'Insurance', 'Media', 'Design', 'Partners', 'Realty'],
  ['Builders', 'Engineering', 'Metalworks', 'Plumbing', 'Electrics', 'Joinery', 'Printing', 'Manufacturing', 'Roofing'],
  ['Clinic', 'Dental', 'Pharmacy', 'Physio', 'Care Home', 'Medical'],
  ['Academy', 'Tutoring'],
  ['Institute'],
  ['Office'],
  ['Hotel', 'Inn', 'Guesthouse', 'Lodge'],
  ['Transport', 'Logistics', 'Taxis', 'Removals', 'Haulage', 'Couriers'],
  ['Studio', 'Gym', 'Gallery', 'Cinema', 'Theatre', 'Dance School'],
];
/** Sectors whose businesses go by "Name's Noun" rather than "Name Noun". */
const POSSESSIVE = new Set<number>([SECTOR.GROCERY, SECTOR.FOOD, SECTOR.RETAIL, SECTOR.FARM, SECTOR.HOTEL, SECTOR.CULTURE]);

/** Public employers: schools, universities, government (and hospitals where care is free for all). */
export function isPublic(sim: Sim, sector: number, r: Region | undefined): boolean {
  if (sector === SECTOR.SCHOOL || sector === SECTOR.UNIVERSITY || sector === SECTOR.GOVERNMENT) return true;
  return sector === SECTOR.HEALTH && econOf(sim, r).rules.uhc && sim.rng.chance(0.6);
}

const key = (region: number, sector: number) => region * 16 + sector;

function nameFor(sim: Sim, owner: Person | undefined, sector: number, b: number | null, regionId: number): string {
  const bn = b != null ? sim.buildings.get(b)?.name : undefined;
  if (bn && !/\d/.test(bn) && !/\b(ST|AVE|RD|BLVD|DR|LN|HWY|STREET|AVENUE|ROAD)\b/i.test(bn)) return bn;
  const nouns = NOUNS[sector] ?? NOUNS[0];
  const noun = nouns[sim.rng.int(nouns.length)];
  const r = sim.regions.get(regionId);
  const last = owner?.last || (r ? sim.label(r) : '') || 'Town';
  return POSSESSIVE.has(sector) ? `${last}'s ${noun}` : `${last} ${noun}`;
}

/** Someone in town to own a business: the able, the well off and the ambitious, not already owners. */
export function pickOwner(sim: Sim, regionId: number, sector: number, not = 0): Person | undefined {
  const list = sim.localsIn(regionId);
  if (!list?.length) return undefined;
  const today = sim.clock.day;
  let best: Person | undefined, bestS = -Infinity;
  for (let k = 0; k < 30; k++) {
    const q = list[sim.rng.int(list.length)];
    if (q.slot < 0 || q.owns || q.id === not || q.prisonUntil > today || q.lifeStage === 'STUDENT' || q.lifeStage === 'CHILD' || q.lifeStage === 'INFANT') continue;
    const age = (today - q.birthDay) / YEAR_DAYS;
    if (age < 24 || age > 75) continue;
    let s = q.talent + Math.log10(1 + Math.max(0, q.cash)) / 6 + (has(q, TRAIT.AMBITIOUS) ? 0.45 : 0) - (has(q, TRAIT.LAZY) ? 0.4 : 0);
    if (q.occ >= 0 && JOBS[q.occ][1] === sector) s += 0.3;
    if (s > bestS) {
      bestS = s;
      best = q;
    }
  }
  return best;
}

export function openBusiness(sim: Sim, owner: Person | undefined, sector: number, regionId: number, building: number | null, cash: number, founded = sim.clock.day): Business {
  const b: Business = {
    id: sim.nextBizId++,
    name: nameFor(sim, owner, sector, building, regionId),
    owner: owner?.id ?? 0,
    founder: owner?.id ?? 0,
    sector, region: regionId, building, founded, gen: 1,
    cash, staff: 0, wages: 0, revenue: 0, profit: 0, drawn: 0, fire: 0,
    luck: 0.9 + sim.rng.next() * 0.2, red: 0, idle: 0, closed: false,
  };
  sim.businesses.set(b.id, b);
  let l = sim.bizIndex.get(key(regionId, sector));
  if (!l) sim.bizIndex.set(key(regionId, sector), (l = []));
  l.push(b);
  if (building != null) sim.bizByBuilding.set(building, b.id);
  if (owner) owner.owns = b.id;
  return b;
}

export function shut(sim: Sim, b: Business) {
  // Kept until the next yearly round has told its staff.
  b.closed = true;
  b.fire = 1;
  const l = sim.bizIndex.get(key(b.region, b.sector));
  if (l) {
    const i = l.indexOf(b);
    if (i >= 0) l.splice(i, 1);
  }
  if (b.building != null && sim.bizByBuilding.get(b.building) === b.id) sim.bizByBuilding.delete(b.building);
  const o = b.owner ? sim.persons.get(b.owner) : undefined;
  if (o && o.owns === b.id) o.owns = 0;
}

/**
 * Someone with a job is taken on by a business: the one owning their building, or (off the map)
 * one in their town and trade, the growing ones more often; a new one opens when the town's are
 * all full up.
 */
export function joinBusiness(sim: Sim, p: Person) {
  p.biz = 0;
  if (p.occ < 0 || !working(p)) return;
  const sector = p.workId != null ? sim.buildings.get(p.workId)?.sector ?? JOBS[p.occ][1] : JOBS[p.occ][1];
  const r = sim.regions.get(p.regionId);
  if (p.owns) {
    const own = sim.businesses.get(p.owns);
    if (own && own.region === p.regionId && (p.workId == null || own.building === p.workId)) {
      p.biz = own.id;
      own.staff++;
      return;
    }
  }
  if (isPublic(sim, sector, r)) return;
  if (p.workId != null) {
    const bid = p.workId;
    const id = sim.bizByBuilding.get(bid);
    let b = id ? sim.businesses.get(id) : undefined;
    if (!b) {
      const bld = sim.buildings.get(bid);
      const rid = bld ? bld.regionId : p.regionId;
      // A business in town without premises moves in; failing that, a new one opens here.
      const l = sim.bizIndex.get(key(rid, sector));
      b = l?.find((x) => x.building == null);
      if (b) {
        b.building = bid;
        sim.bizByBuilding.set(bid, b.id);
        if (bld?.name) b.name = bld.name;
      } else b = openBusiness(sim, pickOwner(sim, rid, sector, p.id) ?? undefined, sector, rid, bid, 0, sim.clock.day - sim.rng.int(40 * YEAR_DAYS));
    }
    p.biz = b.id;
    b.staff++;
    return;
  }
  const l = sim.bizIndex.get(key(p.regionId, sector));
  let pick: Business | undefined;
  if (l?.length) {
    let staff = 0;
    for (const b of l) staff += b.staff;
    const full = staff / l.length >= SIZE[sector] * (0.7 + sim.rng.next() * 0.6);
    if (!full || sim.rng.chance(0.85)) {
      // Growing businesses take on more people.
      let total = 0;
      for (const b of l) total += hireWeight(b);
      let u = sim.rng.next() * total;
      for (const b of l) if ((u -= hireWeight(b)) <= 0) {
        pick = b;
        break;
      }
      pick ??= l[l.length - 1];
    }
  }
  pick ??= openBusiness(sim, pickOwner(sim, p.regionId, sector, p.id), sector, p.regionId, null, 0, sim.clock.day - sim.rng.int(40 * YEAR_DAYS));
  p.biz = pick.id;
  pick.staff++;
}

const hireWeight = (b: Business) => (b.fire > 0 ? 0.05 : Math.max(0.2, 1 + (b.wages > 0 ? (b.profit / b.wages) * 6 : 0)));

/**
 * Starting a business: the ambitious and able with savings, more often when out of work and in
 * good times, in a trade their town is short of.
 */
export function maybeFound(sim: Sim, p: Person, age: number, months: number) {
  if (p.owns || p.study || age < 23 || age > 62 || p.prisonUntil > sim.clock.day || p.health & 2) return;
  const r = sim.regions.get(p.regionId);
  if (!r) return;
  const e = econOf(sim, r);
  const cost = 30000 * e.cost;
  const shares = p.shares * sim.market.stock;
  if (p.cash + shares < cost * 1.3) return;
  let yearly = 0.004 * (0.5 + p.talent) * hiringFactor(sim);
  if (has(p, TRAIT.AMBITIOUS)) yearly *= 3.5;
  if (has(p, TRAIT.LAZY)) yearly *= 0.2;
  if (has(p, TRAIT.RECKLESS)) yearly *= 1.5;
  if (!working(p)) yearly *= 2;
  if (!sim.rng.chance(1 - Math.pow(1 - yearly, months / 12))) return;
  // The trade: what the town lacks, as private businesses go.
  const need = r.need;
  const opts = [SECTOR.FARM, SECTOR.GROCERY, SECTOR.FOOD, SECTOR.RETAIL, SECTOR.OFFICE, SECTOR.INDUSTRY, SECTOR.HEALTH, SECTOR.HOTEL, SECTOR.TRANSPORT, SECTOR.CULTURE];
  const base = [1, 1.2, 2.5, 2.5, 2.5, 1.5, 0.6, 0.4, 0.8, 0.8];
  let total = 0;
  const w = opts.map((s, i) => (total += base[i] * (need ? need[s] : 1), base[i] * (need ? need[s] : 1)));
  let u = sim.rng.next() * total, k = 0;
  while (k < w.length - 1 && (u -= w[k]) > 0) k++;
  let sector: number = opts[k];
  let building: number | null = null;
  if (p.aslot >= 0) {
    // On the map: premises nearby with room and nobody else's business in them.
    const home = sim.homePos(p);
    const b = sim.findJob(home[0], home[1]);
    // Premises with room and nobody else's business in them; failing that, from home.
    if (b && !sim.bizByBuilding.has(b.id) && !isPublic(sim, b.sector, r)) {
      building = b.id;
      if (b.sector) sector = b.sector;
    }
  }
  // Savings first, then shares sold.
  if (p.cash < cost) {
    p.shares = Math.max(0, p.shares - (cost - p.cash) / sim.market.stock);
    p.cash = cost;
  }
  p.cash -= cost;
  const biz = openBusiness(sim, p, sector, p.regionId, building, cost);
  // The founder runs it.
  sim.setJob(p, null);
  p.workPending = false;
  if (building != null) sim.setJob(p, building);
  else p.workPending = true;
  p.occ = OWNER_JOB[sector] ?? OWNER_JOB[SECTOR.OFFICE];
  p.wage = Math.round(wageFor(sim, p, p.occ, e) * 0.7);
  p.raiseDay = sim.clock.day;
  p.unemployedMonths = 0;
  p.biz = biz.id;
  biz.staff = 1;
  sim.reg.event(p.id, sim.clock.day, EV.FOUNDED, sim.reg.str(biz.name));
  if (sim.tally) sim.tally.founded++;
  if (sim.isFav(p.id)) sim.chron([p.id, ` opens ${biz.name} in ${sim.label(r)}`], true);
}

/**
 * The year's accounts of every business, from the staff counted in the yearly round: takings,
 * pay, costs and tax; the owner's share; cutbacks and closures.
 */
export function businessYear(sim: Sim) {
  const rng = sim.rng;
  const g = sim.market.growth;
  const cycle = 1 + 1.8 * (g - 0.022);
  for (const b of [...sim.businesses.values()]) {
    if (b.closed) {
      sim.businesses.delete(b.id);
      continue;
    }
    let owner = b.owner ? sim.persons.get(b.owner) : undefined;
    if (b.owner && !owner) b.owner = 0;
    // Retired owners hand over to a child or sell up, most within a few years, all by 75.
    if (owner && owner.owns === b.id && owner.lifeStage === 'RETIRED' && owner.slot >= 0 && (rng.chance(0.35) || owner.ageYears(sim.clock.day) >= 75)) {
      owner.cash += succession(sim, owner);
      owner = b.owner ? sim.persons.get(b.owner) : undefined;
    }
    if (b.staff <= 0) {
      b.revenue = b.profit = b.drawn = 0;
      if (++b.idle >= 2) shut(sim, b);
      continue;
    }
    b.idle = 0;
    const r = sim.regions.get(b.region);
    // What the town wants of its trade (a village's counts are too few to mean much).
    const need = r?.need ? r.need[b.sector] : 1;
    const sure = r ? Math.min(1, r.residents / 800) : 0;
    const demand = Math.max(0.88, Math.min(1.18, 1 + 0.09 * sure * Math.log2(need)));
    const mgmt = owner ? 0.95 + 0.1 * owner.talent + (has(owner, TRAIT.AMBITIOUS) ? 0.025 : 0) - (has(owner, TRAIT.LAZY) ? 0.04 : 0) : 1;
    b.luck = Math.max(0.8, Math.min(1.2, b.luck * 0.9 + 0.1 * (1 + (rng.next() - 0.5) * 0.16)));
    const revenue = b.wages * 1.2 * demand * cycle * mgmt * b.luck * (1 + (rng.next() - 0.5) * 0.06);
    const costs = b.wages * 1.06;
    let profit = revenue - costs;
    if (profit > 0) profit *= 0.79;
    b.revenue = revenue;
    b.profit = profit;
    b.cash += profit;
    b.drawn = 0;
    const reserve = b.wages * 0.25;
    if (owner && b.cash > reserve) {
      b.drawn = (b.cash - reserve) * 0.8;
      b.cash -= b.drawn;
      owner.cash += b.drawn;
    }
    // In the red and still losing money: cut staff to match.
    if (b.cash < 0) b.red++;
    else b.red = 0;
    b.fire = b.cash < 0 && profit < 0 ? Math.max(0.03, Math.min(0.3, (-profit / b.wages) * 2.5)) : 0;
    // Deep in debt two years running (or very deep at once): bust.
    if ((b.red >= 3 && b.cash < -b.wages * 0.3) || b.cash < -b.wages * 0.8) {
      if (owner) {
        sim.reg.event(owner.id, sim.clock.day, EV.BANKRUPT, sim.reg.str(b.name));
        // The owner stands behind some of the debts.
        owner.cash += b.cash * 0.3;
        if (sim.isFav(owner.id)) sim.chron([owner.id, `'s ${b.name} goes bust`], true);
      }
      if (b.staff >= 200) sim.chron([`${b.name} goes bust: ${b.staff.toLocaleString('en-US')} jobs lost in ${sim.label(r!)}`], false, b.staff >= 1000);
      if (sim.tally) sim.tally.bankrupt++;
      shut(sim, b);
    }
  }
}

/**
 * The yearly count, one person at a time: who works where (the laid off told so), and anyone
 * working without an employer taken on by one.
 */
export function countStaff(sim: Sim, p: Person) {
  if (!p.biz) {
    if (p.lifeStage !== 'ADULT' || p.occ < 0 || !working(p) || p.study) return;
    // joinBusiness counts them in.
    joinBusiness(sim, p);
    const j = p.biz ? sim.businesses.get(p.biz) : undefined;
    if (j) j.wages += p.wage;
    return;
  }
  const b = sim.businesses.get(p.biz);
  if (!b || !working(p)) {
    p.biz = 0;
    return;
  }
  if (b.closed) {
    layOff(sim, p, b, true);
    return;
  }
  if (b.fire > 0 && p.owns !== b.id && sim.rng.chance(b.fire * (has(p, TRAIT.LAZY) ? 1.6 : has(p, TRAIT.AMBITIOUS) ? 0.7 : 1))) {
    layOff(sim, p, b, false);
    return;
  }
  b.staff++;
  b.wages += p.wage;
}

/** Laid off by a business cutting back (or closing). */
export function layOff(sim: Sim, p: Person, b: Business, closed: boolean) {
  const today = sim.clock.day;
  sim.reg.event(p.id, today, EV.LAID_OFF, sim.reg.str(closed ? `${b.name} closed` : `${b.name} cut jobs`));
  sim.setJob(p, null);
  p.workPending = false;
  p.biz = 0;
  p.searchCooldown = today + 30;
  if (sim.tally) sim.tally.layoffs++;
}

/** Reset the counts before the yearly round. */
export function resetCounts(sim: Sim) {
  for (const b of sim.businesses.values()) {
    b.staff = 0;
    b.wages = 0;
  }
}

/** A business when its owner dies: to the eldest grown child, else sold in town, else closed. */
export function succession(sim: Sim, p: Person) {
  if (!p.owns) return 0;
  const b = sim.businesses.get(p.owns);
  p.owns = 0;
  if (!b) return 0;
  const today = sim.clock.day;
  const kids = sim.reg
    .kids(p.id)
    .map((id) => sim.persons.get(id)!)
    .filter((k) => k && !k.owns && today - k.birthDay >= 21 * YEAR_DAYS && k.prisonUntil <= today)
    .sort((a, c) => a.birthDay - c.birthDay);
  const heir = kids.find((k) => k.talent >= 0.3) ?? kids[0];
  if (heir) {
    b.owner = heir.id;
    heir.owns = b.id;
    b.gen++;
    sim.reg.event(heir.id, today, EV.TOOK_OVER, sim.reg.str(b.name));
    if (sim.isFav(heir.id)) sim.chron([heir.id, ` takes over ${b.name}`], true);
    return 0;
  }
  const value = Math.max(0, b.cash + Math.max(0, b.profit) * 3);
  const buyer = pickOwner(sim, b.region, b.sector, p.id);
  if (buyer && buyer.cash >= value * 0.5) {
    buyer.cash -= value;
    b.owner = buyer.id;
    buyer.owns = b.id;
    b.gen = 1;
    sim.reg.event(buyer.id, today, EV.BOUGHT_BIZ, sim.reg.str(b.name));
    return value;
  }
  // Nobody to take it on: it carries on without an owner, worth nothing to the estate.
  b.owner = 0;
  return 0;
}

/** What a business is worth: its money plus a few years' profit. */
export const bizValue = (b: Business) => Math.max(0, b.cash + Math.max(0, b.profit) * 3);

/** Businesses in a set of regions, biggest first. */
export function businessesIn(sim: Sim, regions: Set<number>, limit = 40): Business[] {
  const out: Business[] = [];
  for (const b of sim.businesses.values()) if (regions.has(b.region)) out.push(b);
  out.sort((a, c) => c.staff - a.staff || a.founded - c.founded);
  return out.slice(0, limit);
}
