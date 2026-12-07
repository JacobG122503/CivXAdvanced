/**
 * Moving town, anywhere on Earth. A household that decides to move first picks how far
 * (a nearby town, elsewhere in the region, across the country, or abroad), with odds that depend
 * on age and family: young adults roam furthest, families with children and the elderly stay
 * closer, and children only ever move with their parents. Then a destination within that range,
 * drawn by population (the world's cities, from the gazetteer) and by room to live.
 * Every move has a reason: work, family, a home, retirement, the city, a fresh start. People
 * mostly move to where their relatives already live or to where the jobs are, and someone who moved
 * for work starts there with a job.
 * Nearby moves from a loaded town are driven along the real roads. Every other move takes the time
 * the trip would: by road, by train where there are railways, flying between real airports, or now
 * and then by sea between ports (see travel.ts). Countries let newcomers in by their own rules.
 */
import { CONFIG } from '../config';
import { DAY } from './clock';
import { fastDist, haversine } from '../shared/geo';
import { joinPaths, type Path } from '../path/router';
import { MODE } from '../world/roadGraph';
import { EV, FLAG } from './registry';
import type { Region } from '../world/region';
import type { Household } from './household';
import { movingUnit, split } from './lifecycle';
import { canAfford, econOf, EDU, startJob as econStart } from './economy';
import { chooseMode, HOW, makePlan, MODE as TRAVEL, planPos, type Plan } from './travel';
import { joinBusiness } from './business';
import type { Person } from './person';
import type { Sim } from './sim';

const M = CONFIG.migration;
const NEAR_KM = 40;
const REGIONAL_KM = 300;
/** Pull of a nearby town across a border, relative to one at home: most moves stay in the country. */
const BORDER = 0.06;

/** Why someone moved (stored in their story). */
export const WHY = { WORK: 1, FAMILY: 2, HOME: 3, RETIRE: 4, CITY: 5, FRESH: 6, WITH: 7, STUDY: 8 } as const;

/** "for work", "to be near" (+ the relative), ... */
export function whyText(code: number): string {
  switch (code) {
    case WHY.WORK: return 'for work';
    case WHY.FAMILY: return 'to be near';
    case WHY.HOME: return 'to find a home';
    case WHY.RETIRE: return 'to retire';
    case WHY.CITY: return 'for city life';
    case WHY.FRESH: return 'for a fresh start';
    case WHY.WITH: return 'with';
    case WHY.STUDY: return 'for college';
    default: return '';
  }
}

/** About how long a move of `km` takes, in sim seconds (see travel.ts for the exact legs). */
export function travelSeconds(km: number, mode = 0): number {
  if (mode === TRAVEL.TRAIN) return (1.5 + (km * 1.15) / 130) * 3600;
  if (mode === TRAVEL.SHIP) return (12 + (km * 1.3) / 33) * 3600;
  if (mode === TRAVEL.CAR || (!mode && km <= 900)) return (0.5 + km / 75 + (km > 600 ? 9 : 0)) * 3600;
  // To the airport, check in, fly, land, get to the new place.
  return (5 + km / 820 + 1.5) * 3600;
}

/** Fare per person (US$ at US prices): fuel for the car, a train ticket, a flight, a passage by sea. */
function tripCost(km: number, mode: number) {
  if (mode === TRAVEL.TRAIN) return 20 + km * 0.12;
  if (mode === TRAVEL.PLANE) return 120 + km * 0.07;
  if (mode === TRAVEL.SHIP) return 150 + km * 0.025;
  return (km * 0.12) / 2;
}

/** Cities within NEAR_KM of each town, kept: the gazetteer never changes. */
const nearCache = new Map<number, { city: Int32Array; km: Float32Array }>();
function nearCities(sim: Sim, from: Region) {
  let c = nearCache.get(from.id);
  if (c) return c;
  const city: number[] = [], kms: number[] = [];
  sim.gaz!.within(from.placeLng, from.placeLat, NEAR_KM, (i, km) => {
    if (km < 2) return;
    city.push(i);
    kms.push(km);
  });
  c = { city: Int32Array.from(city), km: Float32Array.from(kms) };
  if (nearCache.size > 20000) nearCache.clear();
  nearCache.set(from.id, c);
  return c;
}

/** Weighted pull of every known destination within the migration radius. */
export function pullWeights(sim: Sim, from: Region, maxKm = Infinity): { r: Region; w: number; km: number }[] {
  const out: { r: Region; w: number; km: number }[] = [];
  const home = sim.countryOf(from);
  const held = sim.confined(from);
  for (const c of sim.regions.candidatesFor(from)) {
    if (c.km > maxKm) continue;
    const r = sim.regions.get(c.id);
    if (!r || r === from || r.loading || (held && !sim.inLimit(r))) continue;
    const vac = r.vacancy;
    if (vac <= 0) continue;
    const connected = sim.regions.connected(r) ? 1 : M.unconnectedFactor;
    const border = home >= 0 && sim.countryOf(r) !== home ? BORDER : 1;
    const w = Math.pow(vac, 0.85) * Math.exp(-c.km / M.decayKm) * connected * border;
    if (w > 0) out.push({ r, w, km: c.km });
  }
  return out;
}

function weighted<T extends { w: number }>(sim: Sim, list: T[]): T | null {
  let total = 0;
  for (const x of list) total += x.w;
  if (total <= 0) return null;
  let u = sim.rng.next() * total;
  for (const x of list) if ((u -= x.w) <= 0) return x;
  return list[list.length - 1];
}

type Band = 'near' | 'regional' | 'country' | 'abroad';

/** How far a household goes, by who is in it and why they move. */
function pickBand(sim: Sim, unit: Person[], pressured: boolean): Band {
  const today = sim.clock.day;
  const age = unit[0].ageYears(today);
  const kids = unit.filter((m) => m.ageYears(today) < 18).length;
  let near = 0.45, regional = 0.3, country = 0.2, abroad = 0.05;
  if (age < 30) {
    country *= 1.25;
    abroad *= 1.4;
  } else if (age >= 65) {
    near *= 1.5;
    country *= 0.8;
    abroad *= 0.4;
  } else if (age >= 50) {
    near *= 1.2;
    abroad *= 0.7;
  }
  if (kids) {
    near *= 1.25;
    country *= 0.8;
    abroad *= 0.5;
  }
  if (pressured) {
    near *= 1.3;
    regional *= 1.2;
    abroad *= 0.6;
  }
  let u = sim.rng.next() * (near + regional + country + abroad);
  if ((u -= near) < 0) return 'near';
  if ((u -= regional) < 0) return 'regional';
  if ((u -= country) < 0) return 'country';
  return 'abroad';
}

/** Where a household leaving `from` goes; null if nowhere suitable was found. */
export function chooseDestination(sim: Sim, from: Region, unit: Person[], pressured: boolean, why = 0): Region | null {
  const g = sim.gaz;
  const lng = from.placeLng, lat = from.placeLat;
  // Work and city life draw people to big places; retirement to small ones.
  const sizeExp = why === WHY.WORK ? 1 : why === WHY.CITY ? 1.25 : why === WHY.RETIRE ? 0.45 : 0.85;
  // Held in by the limit: a town's own neighbourhoods only, or places in the state or country.
  const held = sim.confined(from);
  if (held && (sim.limit!.kind === 'town' || !g)) {
    const pick = weighted(sim, pullWeights(sim, from));
    return pick && pick.r.vacancy >= 1 ? pick.r : null;
  }
  const ok = (i: number) => !held || sim.cityInLimit(i);
  for (let attempt = 0; attempt < (held ? 5 : 3); attempt++) {
    let band = attempt === 2 ? 'near' : pickBand(sim, unit, pressured);
    if (held && band === 'abroad') band = 'country';
    if (why === WHY.HOME && band !== 'near') band = 'regional';
    if (why === WHY.CITY && band === 'near') band = 'regional';
    let dest: Region | null = null;
    if (!g) {
      const pick = weighted(sim, pullWeights(sim, from));
      if (pick) dest = pick.r;
    } else if (band === 'near') {
      // A town nearby, by size and distance (rarely across a border).
      const home = sim.countryOf(from);
      const near = nearCities(sim, from);
      const n = near.city.length;
      if (n) {
        const w = new Float64Array(n);
        let total = 0;
        for (let k = 0; k < n; k++) {
          const i = near.city[k];
          const border = home >= 0 && g.country[i] !== home ? BORDER : 1;
          total += w[k] = ok(i) ? Math.pow(g.pop[i], sizeExp) * Math.exp(-near.km[k] / M.decayKm) * border : 0;
        }
        let u = sim.rng.next() * total, k = 0;
        while (k < n - 1 && (u -= w[k]) > 0) k++;
        if (total > 0) dest = sim.cityRegion(near.city[k]);
      }
    } else if (band === 'regional') {
      // Mostly within the country: a city across the border is only kept now and then.
      const home = sim.countryOf(from);
      const i = g.sampleNear(sim.rng, lng, lat, NEAR_KM, REGIONAL_KM, (km) => Math.exp(-km / 110), (c) => ok(c) && (home < 0 || g.country[c] === home || sim.rng.chance(BORDER)) && sizeOk(sim, g.pop[c], sizeExp));
      if (i >= 0) dest = sim.cityRegion(i);
    } else if (held && sim.limit!.kind === 'state') {
      // Across the state: anywhere in it, the bigger places likelier.
      const i = g.sampleNear(sim.rng, lng, lat, REGIONAL_KM / 2, 1500, () => 1, (c) => ok(c) && sizeOk(sim, g.pop[c], sizeExp));
      if (i >= 0) dest = sim.cityRegion(i);
    } else {
      const home = sim.countryOf(from);
      for (let k = 0; k < 16 && !dest; k++) {
        const i = band === 'country' ? g.sample(sim.rng, home) : g.sample(sim.rng);
        if (i < 0) break;
        const km = haversine(lng, lat, g.lng[i], g.lat[i]) / 1000;
        if (band === 'country' ? km < REGIONAL_KM : g.country[i] === home) continue;
        if (!sizeOk(sim, g.pop[i], sizeExp)) continue;
        // Abroad: neighbouring countries are likelier than the far side of the world.
        if (band === 'abroad' && !sim.rng.chance(Math.pow(2500 / (km + 2500), 0.8))) continue;
        dest = sim.cityRegion(i);
      }
    }
    if (dest && dest !== from && dest.vacancy >= 1 && (!held || sim.inLimit(dest)) && letIn(sim, from, dest, unit, why)) return dest;
  }
  return null;
}

/**
 * Whether a country lets a household in: its openness, more for the skilled, the well off and
 * those joining family; always within a country.
 */
function letIn(sim: Sim, from: Region, to: Region, unit: Person[], why: number): boolean {
  const a = sim.countryOf(from), b = sim.countryOf(to);
  if (a === b || a < 0 || b < 0) return true;
  const e = econOf(sim, to);
  const lead = unit[0];
  let chance = e.rules.open;
  if (lead && lead.edu >= EDU.BACHELOR) chance += 0.3;
  if (lead && lead.cash > 80000 * e.cost) chance += 0.2;
  if (why === WHY.FAMILY || why === WHY.STUDY) chance += 0.35;
  if (lead?.record) chance -= 0.3;
  if (sim.rng.chance(Math.max(0, Math.min(1, chance)))) return true;
  if (sim.tally) sim.tally.refused++;
  return false;
}

/** Thin out towns by size when a mover cares about it (samples are drawn by population ^ 0.85). */
function sizeOk(sim: Sim, pop: number, exp: number) {
  if (exp === 0.85) return true;
  const ratio = Math.pow(Math.max(1000, pop) / 50000, exp - 0.85);
  return sim.rng.chance(Math.min(1, ratio));
}

export function recordFlow(sim: Sim, from: number, to: number, n: number) {
  if (n <= 0) return;
  const key = `${from}>${to}`;
  let f = sim.flows.get(key);
  if (!f) sim.flows.set(key, (f = { from, to, count: 0, last: 0 }));
  f.count += n;
  if (sim.tally) {
    sim.tally.moved += n;
    sim.tally.flows.set(key, (sim.tally.flows.get(key) ?? 0) + n);
  }
  const a = sim.regions.get(from), b = sim.regions.get(to);
  if (a) a.stats.outMig += n;
  if (b) b.stats.inMig += n;
}

/** A person (with their partner and young children) decides to move town. */
export function tryMigrate(sim: Sim, p: Person, pressured: boolean) {
  const from = sim.regions.get(p.regionId);
  if (!from) return;
  const unit = movingUnit(sim, p);
  const rng = sim.rng;
  const today = sim.clock.day;
  const age = p.ageYears(today);
  const kids = unit.length > (p.partnerId != null ? 2 : 1);
  const pushed = !p.housed || p.homePressure >= 12 || p.unemployedMonths >= 6;
  // Roots: someone who just moved, or has parents or grown children in town, mostly stays put.
  const last = sim.reg.lastEvent(p.id, EV.MOVED);
  if (!pushed && today - last < 3 * 365 && rng.chance(0.8)) return;
  const rooted = closeFamilyHere(sim, p);
  if (!pushed && rooted && rng.chance(0.6)) return;
  // Family first: the old move near their children, young parents near the grandparents.
  let leftBehind: Person | null = null;
  // A partner who lives elsewhere: a spouse comes along; otherwise the move ends it.
  if (p.partnerId != null && !unit.some((m) => m.id === p.partnerId)) {
    const q = sim.persons.get(p.partnerId);
    if (q && q.state !== 'MIGRATING' && sim.reg.has(p.id, FLAG.MARRIED)) unit.push(q);
    else if (q) leftBehind = q;
  }
  const fam = rooted ? null : familyTown(sim, p, age);
  if (fam && rng.chance(age >= 65 ? 0.65 : kids ? 0.4 : 0.25) && fam.r.vacancy >= 1 && sim.moveOk(p.regionId, fam.r)) {
    if (leftBehind) split(sim, p, leftBehind, false, false);
    beginMigration(sim, unit, fam.r, undefined, 0, WHY.FAMILY, fam.rel);
    return;
  }
  let why: number;
  if (!p.housed || p.homePressure >= 12) why = WHY.HOME;
  else if (p.unemployedMonths >= 6 && !(p.health & 2)) why = WHY.WORK;
  else if (age >= 62) why = WHY.RETIRE;
  else if (age < 32 && !kids) why = rng.chance(0.55) ? WHY.WORK : rng.chance(0.6) ? WHY.CITY : WHY.FRESH;
  else why = rng.chance(0.7) ? WHY.WORK : WHY.FRESH;
  const target = chooseDestination(sim, from, unit, pressured, why);
  if (!target) return;
  if (leftBehind) split(sim, p, leftBehind, false, false);
  beginMigration(sim, unit, target, undefined, 0, why);
}

/** Parents or children (not in the same home) living in the same town. */
function closeFamilyHere(sim: Sim, p: Person): boolean {
  const reg = sim.reg;
  const here = (id: number) => {
    const q = sim.persons.get(id);
    return !!q && q.regionId === p.regionId && q.householdId !== p.householdId && q.state !== 'MIGRATING';
  };
  for (const k of reg.kids(p.id)) if (here(k)) return true;
  for (const par of reg.parents(p.id)) if (here(par)) return true;
  return false;
}

/** A living relative's town elsewhere: children (for the old), parents, siblings. */
function familyTown(sim: Sim, p: Person, age: number): { r: Region; rel: number } | null {
  const reg = sim.reg;
  const cands: { id: number; w: number }[] = [];
  const add = (id: number, w: number) => {
    const q = sim.persons.get(id);
    if (q && q.regionId !== p.regionId && q.state !== 'MIGRATING' && q.housed) cands.push({ id, w });
  };
  for (const k of reg.kids(p.id)) add(k, age >= 55 ? 4 : 1);
  for (const par of reg.parents(p.id)) {
    add(par, age < 45 ? 2 : 1);
    for (const s of reg.kids(par)) if (s !== p.id) add(s, 0.7);
  }
  if (!cands.length) return null;
  let total = 0;
  for (const c of cands) total += c.w;
  let u = sim.rng.next() * total;
  let pick = cands[0];
  for (const c of cands) if ((u -= c.w) <= 0) { pick = c; break; }
  const r = sim.regions.get(sim.persons.get(pick.id)!.regionId);
  return r ? { r, rel: pick.id } : null;
}

/**
 * People who found no home where they are (spawned into a full town, or left homeless) move to
 * towns with room: nearest first by pull, then further afield. Returns the units nobody took.
 */
export function relocate(sim: Sim, units: Person[][], from: Region, origin: [number, number]): Person[][] {
  type Cand = { r?: Region; city?: number; w: number; left: number };
  const ws: Cand[] = pullWeights(sim, from).map((x) => ({ r: x.r, w: x.w, left: Math.floor(x.r.vacancy) }));
  const g = sim.gaz;
  if (g) {
    const home = sim.countryOf(from);
    const held = sim.confined(from);
    g.within(from.placeLng, from.placeLat, REGIONAL_KM, (i, km) => {
      if (held && !sim.cityInLimit(i)) return;
      const r = sim.regions.get(sim.regions.grid.idOf(g.lng[i], g.lat[i]));
      if (r && r.homeCap > 0) return;
      const homes = g.pop[i] / CONFIG.estimate.personsPerHousehold;
      const border = home >= 0 && g.country[i] !== home ? BORDER : 1;
      ws.push({ city: i, w: Math.pow(homes, 0.85) * Math.exp(-km / 40) * 0.5 * border, left: Math.floor(homes) });
    });
  }
  const paths = new Map<number, Path | null>();
  const stuck: Person[][] = [];
  let i = 0;
  for (; i < units.length; i++) {
    let total = 0;
    for (const x of ws) if (x.left > 0) total += x.w;
    let target: Region | null = null;
    if (total > 0) {
      let u = sim.rng.next() * total;
      let pick = ws[0];
      for (const x of ws) {
        if (x.left <= 0) continue;
        pick = x;
        if ((u -= x.w) <= 0) break;
      }
      pick.left--;
      target = pick.r ?? sim.cityRegion(pick.city!);
    } else target = chooseDestination(sim, from, units[i], true);
    if (target && !sim.moveOk(from.id, target)) {
      stuck.push(units[i]);
      continue;
    }
    if (!target) break;
    let path = paths.get(target.id);
    const km = fastDist(origin[0], origin[1], target.placeLng, target.placeLat) / 1000;
    if (path === undefined && !sim.isFast() && km < 250) paths.set(target.id, (path = planTrip(sim, origin, [target.placeLng, target.placeLat], target)));
    beginMigration(sim, units[i], target, path ?? undefined, sim.rng.range(0, 3600));
  }
  return stuck.concat(units.slice(i));
}

export function beginMigration(sim: Sim, unit: Person[], target: Region, shared?: Path, delay = 0, why: number = WHY.HOME, rel = 0) {
  if (!unit.length) return;
  const lead = unit[0];
  if (!sim.moveOk(lead.regionId, target)) return;
  const fromRegion = lead.regionId;
  const from = sim.regions.get(fromRegion);
  const today = sim.clock.day;
  // The story: why the lead moved; everyone else came with them.
  for (const m of unit) {
    const code = m === lead ? why : WHY.WITH;
    const about = m === lead ? rel : lead.id;
    // The reason fits in three bits; going to college has its own marker.
    if (code === WHY.STUDY) sim.reg.event(m.id, today, EV.WHY_STUDY, 0);
    else sim.reg.event(m.id, today, EV.WHY, code | (about << 3));
  }
  const hh = sim.newHousehold();
  hh.why = why;
  for (const m of unit) {
    sim.moveToHousehold(m, hh);
    sim.setJob(m, null);
    sim.setSchool(m, null);
    m.workPending = m.schoolPending = false;
    // A student moving for college has a seat waiting in the new town.
    if (m.study && m.lifeStage === 'ADULT') m.schoolPending = true;
  }
  hh.migrating = true;
  hh.targetRegion = target.id;
  recordFlow(sim, fromRegion, target.id, unit.length);
  sim.onMigrate(unit, from, target);

  const km = haversine(lead.x, lead.y, target.placeLng, target.placeLat) / 1000;
  // Only a trip that starts on screen and stays within driving range is driven on the map. Any
  // other is off the map for as long as the drive or the flight takes.
  // Decided overnight (the daily round of life events): they set off some time the next day.
  const tod = sim.now % DAY;
  if (!delay && !sim.isFast() && tod < 6 * 3600) delay = (7 + sim.rng.next() * 11) * 3600 - tod;
  // On screen and within driving range: driven on the map, along the streets and roads, when they
  // connect all the way (else the trip happens off the map, like a longer one).
  let path: Path | null = null;
  let dest: [number, number] = [target.placeLng, target.placeLat];
  if (!(sim.isFast() || lead.aslot < 0 || km > 250)) {
    if (target.state === 'ACTIVE' && target.detail) {
      const c = target.center;
      const home = sim.findHome(c, 4000, target.id) ?? sim.findHome(c, 30000, target.id);
      if (home) {
        home.reserved++;
        sim.touchFree(home);
        hh.reservedHome = home.id;
        dest = home.pos;
      }
    }
    path = shared ?? planTrip(sim, [lead.x, lead.y], dest, target);
    if (!path && hh.reservedHome != null) {
      const home = sim.buildings.get(hh.reservedHome);
      if (home) {
        home.reserved = Math.max(0, home.reserved - 1);
        sim.touchFree(home);
      }
      hh.reservedHome = null;
    }
  }
  if (!path) {
    hh.departAt = sim.now + delay;
    hh.fromLng = lead.x;
    hh.fromLat = lead.y;
    // How they go: by car, train, plane or ship; the fares come out of their savings.
    const ea = econOf(sim, from), eb = econOf(sim, target);
    const fare = tripCost(km, TRAVEL.PLANE) * unit.length * ea.cost;
    let cash = 0;
    for (const m of unit) cash += Math.max(0, m.cash);
    hh.mode = chooseMode(hh.id, km, ea.code, eb.code, [lead.x, lead.y], [target.placeLng, target.placeLat], cash < fare);
    hh.plan = null;
    const cost = tripCost(km, hh.mode) * unit.length * ea.cost;
    for (const m of unit) if (m.lifeStage === 'ADULT' || m.lifeStage === 'RETIRED') {
      m.cash -= cost / unit.filter((q) => q.lifeStage === 'ADULT' || q.lifeStage === 'RETIRED').length;
      break;
    }
    // Skipping years, the exact route doesn't matter: just how long it takes.
    if (!sim.isFast()) hh.plan = roadPlan(sim, makePlan(hh.mode, [lead.x, lead.y], [target.placeLng, target.placeLat]));
    hh.arriveAt = hh.departAt + (hh.plan ? hh.plan.total : travelSeconds(km, hh.mode));
    for (const m of unit) {
      m.state = 'MIGRATING';
      m.at = null;
      m.away = false;
      m.path = null;
      m.routePending = false;
      m.migrationTargetRegion = target.id;
      sim.refreshAwake(m);
    }
    sim.transit.push(hh);
    return;
  }
  for (const m of unit) {
    m.state = 'MIGRATING';
    m.at = null;
    m.away = false;
    m.path = path;
    m.departT = sim.now + delay;
    m.pathIdx = 0;
    m.pathTarget = hh.reservedHome;
    m.routePending = false;
    m.migrationTargetRegion = target.id;
    sim.refreshAwake(m);
  }
}

/**
 * A move driven on the map, entirely on roads: along the streets on screen when they reach the new
 * home; else the streets to a junction of the major roads, those roads to near the new town, and
 * (when the new town is on screen too) its streets to the door. Each part starts exactly where the
 * last one ended. Null when the roads don't connect: then the move happens off the map.
 */
export function planTrip(sim: Sim, from: [number, number], to: [number, number], target: Region): Path | null {
  const g = sim.router.graph;
  if (!g || !g.nodeCount) return null;
  const onTarget = target.state === 'ACTIVE' && target.detail;
  if (onTarget) {
    const p = streetRoute(sim, from, to);
    if (p) return p;
  }
  const ic = sim.interCity;
  if (!ic.nodeCount) return null;
  // Where the streets of each end's town meet the major roads (the same junctions in both networks).
  const s0 = g.nearestNode(from[0], from[1], 400), d0 = onTarget ? g.nearestNode(to[0], to[1], 400) : -1;
  if (s0 < 0 || (onTarget && d0 < 0)) return null;
  const localIn = (i: number, c: number) => {
    const k = g.index.get(ic.osmIds[i]);
    return k !== undefined && g.comp[k] === c ? k : -1;
  };
  let x = -1, xs = Infinity, y = -1, ys = Infinity;
  for (let i = 0; i < ic.nodeCount; i++) {
    const dFrom = fastDist(from[0], from[1], ic.lng[i], ic.lat[i]);
    const dTo = fastDist(to[0], to[1], ic.lng[i], ic.lat[i]);
    if (dFrom < 15000 && dFrom + dTo < xs && localIn(i, g.comp[s0]) >= 0) {
      xs = dFrom + dTo;
      x = i;
    }
    if (onTarget && dTo < 15000 && dTo < ys && localIn(i, g.comp[d0]) >= 0) {
      ys = dTo;
      y = i;
    }
  }
  if (!onTarget) y = ic.nearestNode(to[0], to[1], 15000);
  if (x < 0 || y < 0) return null;
  const coarse = ic.route(x, y);
  if (!coarse) return null;
  const leg1 = streetRoute(sim, from, [ic.lng[x], ic.lat[x]], localIn(x, g.comp[s0]), s0);
  if (!leg1) return null;
  const parts = [leg1, coarse];
  if (onTarget) {
    const leg3 = streetRoute(sim, [ic.lng[y], ic.lat[y]], to, d0, localIn(y, g.comp[d0]));
    if (!leg3) return null;
    parts.push(leg3);
  }
  return joinPaths(parts, 15);
}

/** A drive over the streets on screen (from the nearest street node to each end, or given nodes). */
function streetRoute(sim: Sim, from: [number, number], to: [number, number], dst?: number, src?: number): Path | null {
  const g = sim.router.graph!;
  const s = src ?? g.nearestNode(from[0], from[1], 400);
  const d = dst ?? g.nearestNode(to[0], to[1], 400);
  if (s < 0 || d < 0) return null;
  return sim.router.route(from, s, d, to, MODE.DRIVE);
}

/** The major roads between two places, thinned to a point every ~250 m (null where they don't reach). */
const roadCache = new Map<string, [number, number][] | null>();
let roadVersion = -1;
function roadBetween(sim: Sim, a: [number, number], b: [number, number]): [number, number][] | null {
  const ic = sim.interCity;
  if (!ic.nodeCount) return null;
  if (roadVersion !== ic.version) {
    roadCache.clear();
    roadVersion = ic.version;
  }
  const s = ic.nearestNode(a[0], a[1], 15000), d = ic.nearestNode(b[0], b[1], 15000);
  if (s < 0 || d < 0 || s === d) return null;
  const key = `${s}:${d}`;
  if (roadCache.has(key)) return roadCache.get(key)!;
  const p = ic.route(s, d);
  let pts: [number, number][] | null = null;
  if (p) {
    pts = [[p.pts[0], p.pts[1]]];
    const n = p.cum.length;
    for (let i = 1; i < n; i++) {
      const q: [number, number] = [p.pts[i * 2], p.pts[i * 2 + 1]];
      const last = pts[pts.length - 1];
      if (i === n - 1 || fastDist(last[0], last[1], q[0], q[1]) >= 250) pts.push(q);
    }
  }
  if (roadCache.size > 2000) roadCache.clear();
  roadCache.set(key, pts);
  return pts;
}

/**
 * Off the map, the car parts of a trip follow the major roads (from the junction nearest the start
 * to the one nearest the end); a part the roads loaded so far don't cover isn't drawn until they do
 * (the roads under it are fetched).
 */
function roadPlan(sim: Sim, plan: Plan): Plan {
  for (const l of plan.legs) {
    if (l.how !== HOW.ROAD || (l.raw && !l.hidden)) continue;
    l.raw ??= [l.pts[0], l.pts[l.pts.length - 1]];
    const r = roadBetween(sim, l.raw[0], l.raw[1]);
    l.hidden = !(r && r.length >= 2);
    if (r && !l.hidden) l.pts = r;
  }
  plan.icv = sim.interCity.version;
  return plan;
}

/** A moving household reaches its new town. */
export function arriveHousehold(sim: Sim, hh: Household) {
  const target = hh.targetRegion != null ? sim.regions.get(hh.targetRegion) : undefined;
  const members = [...hh.members].map((id) => sim.persons.get(id)!).filter(Boolean);
  hh.migrating = false;
  hh.targetRegion = null;
  hh.arriveAt = null;
  if (!members.length) return;
  const forWork = hh.why === WHY.WORK;
  hh.why = 0;
  const r = target ?? sim.regions.get(members[0]?.regionId ?? -1);
  if (!r) return;
  r.everPopulated = true;
  if (r.state === 'UNLOADED') r.state = 'AGGREGATE';
  if (r.state === 'ACTIVE' && r.detail) {
    let homeId = hh.reservedHome;
    if (homeId != null) {
      const b = sim.buildings.get(homeId);
      if (b) b.reserved = Math.max(0, b.reserved - 1);
      sim.touchFree(b);
      if (!b || b.homeCap - b.households.size <= 0) homeId = null;
    }
    hh.reservedHome = null;
    if (homeId == null) {
      const lead = members[0];
      homeId = sim.findHome(lead && lead.state === 'MIGRATING' ? [lead.x, lead.y] : r.center, 30000, r.id)?.id ?? null;
    }
    for (const m of members) m.regionId = r.id;
    // A home costs money: those who can't pay end up on the street (and soon move on).
    if (homeId != null && !canAfford(sim, members, r, true)) homeId = null;
    sim.setHome(hh, homeId);
    const b = homeId != null ? sim.buildings.get(homeId) : undefined;
    for (const m of members) {
      m.path = null;
      m.at = b ? b.id : null;
      m.state = 'AT_HOME';
      m.migrationTargetRegion = null;
      m.unemployedMonths = 0;
      m.homePressure = 0;
      m.searchCooldown = 0;
      if (b) {
        m.x = b.cx;
        m.y = b.cy;
      }
      sim.refreshAwake(m);
      sim.ensureAssignments(m);
    }
    return;
  }
  if (forWork) startJob(sim, members[0], r);
  // A town that isn't loaded: they live there dormant; their address is picked when it loads.
  hh.reservedHome = null;
  sim.placeHousehold(hh, canAfford(sim, members, r, true) ? r.id : null, null);
  const [x, y] = sim.spotIn(r);
  for (const m of members) {
    m.regionId = r.id;
    m.path = null;
    m.at = null;
    m.away = false;
    m.state = 'AT_HOME';
    m.migrationTargetRegion = null;
    m.unemployedMonths = 0;
    m.homePressure = 0;
    m.searchCooldown = 0;
    m.x = x;
    m.y = y;
    sim.refreshAwake(m);
  }
}

/** Someone who moved for work starts the job they came for. */
function startJob(sim: Sim, p: Person, r: Region) {
  if (p.lifeStage !== 'ADULT' || p.workId != null || p.workPending) return;
  p.workPending = true;
  p.unemployedMonths = 0;
  r.employed++;
  econStart(sim, p, -1);
  joinBusiness(sim, p);
  const b = p.biz ? sim.businesses.get(p.biz) : undefined;
  sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(sim.jobLabel(p, b ? b.name : `work in ${sim.label(r)}`)));
}

/** Households travelling off the map that have arrived by now. */
export function checkTransit(sim: Sim) {
  const T = sim.transit;
  const now = sim.now;
  for (let i = 0; i < T.length; i++) {
    const hh = T[i];
    if (hh.migrating && hh.arriveAt != null && now < hh.arriveAt) continue;
    T[i] = T[T.length - 1];
    T.pop();
    i--;
    if (hh.migrating) arriveHousehold(sim, hh);
  }
}

/**
 * Where a household travelling off the map is now, the share of the trip done, which way they're
 * heading, and how (travel HOW: on the road, in the air, waiting at an airport, port or station,
 * at sea, on a train), and where they wait.
 */
export function transitPos(sim: Sim, hh: Household): { pos: [number, number]; done: number; heading: number; how: number; at?: string; hidden?: boolean } {
  const t = hh.targetRegion != null ? sim.regions.get(hh.targetRegion) : undefined;
  if (!t || hh.arriveAt == null) return { pos: [hh.fromLng, hh.fromLat], done: 0, heading: 0, how: 0 };
  const span = Math.max(1, hh.arriveAt - hh.departAt);
  const done = Math.max(0, Math.min(1, (sim.now - hh.departAt) / span));
  if (!hh.plan) {
    const a: [number, number] = [hh.fromLng, hh.fromLat], b: [number, number] = [t.placeLng, t.placeLat];
    if (!hh.mode) {
      const from = sim.regions.at(a[0], a[1]);
      hh.mode = chooseMode(hh.id, haversine(a[0], a[1], b[0], b[1]) / 1000, econOf(sim, from).code, econOf(sim, t).code, a, b, false);
    }
    hh.plan = roadPlan(sim, makePlan(hh.mode, a, b));
  } else if (hh.plan.icv !== sim.interCity.version && performance.now() < sim.replanUntil && hh.plan.legs.some((l) => l.hidden)) {
    // More roads arrived: lay the drives that had none on them.
    roadPlan(sim, hh.plan);
  }
  const q = planPos(hh.plan, done);
  return { pos: q.pos, done, heading: q.heading, how: q.how, at: q.at, hidden: q.hidden };
}

export { HOW };

