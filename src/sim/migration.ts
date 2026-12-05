/**
 * Migration: push (no home, no job, stuck at home) and pull (free homes, weighted by distance
 * and by whether the inter-city network reaches the place, gravity-style).
 * Individuals in ACTIVE regions travel the real roads; aggregate regions exchange flows of people.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { joinPaths, straightPath, type Path } from '../path/router';
import { MODE } from '../world/roadGraph';
import type { Region } from '../world/region';
import {
  addPacket, addPersonToCohort, cohortAdults, cohortPop, familiesFromCohort, homeVacancy, placeFamilies, splitPacket,
} from './aggregate';
import type { Household } from './household';
import { movingUnit } from './lifecycle';
import type { Person } from './person';
import type { Rng } from './rng';
import type { Sim } from './sim';

const M = CONFIG.migration;

/** Weighted pull of every candidate destination for people leaving `from`. */
export function pullWeights(sim: Sim, from: Region): { r: Region; w: number }[] {
  const out: { r: Region; w: number }[] = [];
  for (const c of sim.regions.candidatesFor(from)) {
    const r = sim.regions.get(c.id);
    if (!r || r === from || r.loading) continue;
    const vac = homeVacancy(r);
    if (vac <= 0) continue;
    const connected = sim.regions.connected(r) ? 1 : M.unconnectedFactor;
    const w = Math.pow(vac, 0.85) * Math.exp(-c.km / M.decayKm) * connected;
    if (w > 0) out.push({ r, w });
  }
  return out;
}

/**
 * Beyond the usual migration radius: every known town with room, at any distance, nearest first.
 * Weighted low, so they only matter once everything closer is full.
 */
function farWeights(sim: Sim, from: Region): { r: Region; w: number }[] {
  const near = new Set(sim.regions.candidatesFor(from).map((c) => c.id));
  const out: { r: Region; w: number; km: number }[] = [];
  for (const r of sim.regions.all()) {
    if (r === from || near.has(r.id) || r.loading || r.homeCap <= 0) continue;
    const vac = homeVacancy(r);
    if (vac <= 0) continue;
    const km = fastDist(from.placeLng, from.placeLat, r.placeLng, r.placeLat) / 1000;
    out.push({ r, km, w: Math.pow(vac, 0.85) * 1e-6 * Math.exp(-km / 500) });
  }
  out.sort((a, b) => a.km - b.km);
  return out.slice(0, 200);
}

export function pickTarget(sim: Sim, from: Region, rng: Rng): Region | null {
  const ws = pullWeights(sim, from);
  if (!ws.length) return null;
  let total = 0;
  for (const x of ws) total += x.w;
  let u = rng.next() * total;
  for (const x of ws) {
    u -= x.w;
    if (u <= 0) return x.r;
  }
  return ws[ws.length - 1].r;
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

/** An individual (and their partner and young children) considers leaving the region. */
export function tryMigrate(sim: Sim, p: Person, pressured: boolean) {
  const from = sim.regions.get(p.regionId);
  if (!from) return;
  // Without pressure, only move if somewhere else has clearly more room.
  const target = pickTarget(sim, from, sim.rng);
  if (!target) return;
  if (!pressured && homeVacancy(target) < 3) return;
  beginMigration(sim, movingUnit(sim, p), target);
}

/**
 * People who found no home where they appeared move to towns with room, each drawn by pull, on one
 * shared route per destination, leaving over the next hour. Returns the units nobody could take.
 */
export function relocate(sim: Sim, units: Person[][], from: Region, origin: [number, number]): Person[][] {
  const ws = [...pullWeights(sim, from), ...farWeights(sim, from)].map((x) => ({ ...x, left: Math.floor(homeVacancy(x.r)) }));
  const paths = new Map<number, Path>();
  let i = 0;
  for (; i < units.length; i++) {
    let total = 0;
    for (const x of ws) if (x.left > 0) total += x.w;
    if (total <= 0) break;
    let u = sim.rng.next() * total;
    let pick = ws[0];
    for (const x of ws) {
      if (x.left <= 0) continue;
      pick = x;
      if ((u -= x.w) <= 0) break;
    }
    pick.left--;
    let path = paths.get(pick.r.id);
    if (!path && !sim.isFast()) paths.set(pick.r.id, (path = planTrip(sim, origin, [pick.r.placeLng, pick.r.placeLat], pick.r)));
    beginMigration(sim, units[i], pick.r, path, sim.rng.range(0, 3600));
  }
  return units.slice(i);
}

export function beginMigration(sim: Sim, unit: Person[], target: Region, shared?: Path, delay = 0) {
  if (!unit.length) return;
  const lead = unit[0];
  const fromRegion = lead.regionId;
  const hh = sim.newHousehold();
  for (const m of unit) {
    sim.moveToHousehold(m, hh);
    sim.setJob(m, null);
    sim.setSchool(m, null);
  }
  hh.migrating = true;
  hh.targetRegion = target.id;
  recordFlow(sim, fromRegion, target.id, unit.length);

  let dest: [number, number] = [target.placeLng, target.placeLat];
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
  if (sim.isFast()) {
    arriveHousehold(sim, hh);
    return;
  }
  const from: [number, number] = [lead.x, lead.y];
  const path = shared ?? planTrip(sim, from, dest, target);
  for (const m of unit) {
    m.state = 'MIGRATING';
    m.at = null;
    m.path = path;
    m.departT = sim.now + delay;
    m.pathIdx = 0;
    m.pathTarget = hh.reservedHome;
    m.routePending = false;
    m.migrationTargetRegion = target.id;
  }
}

/** Long trip: local streets -> inter-city on-ramp -> major roads -> off-ramp -> local streets. */
export function planTrip(sim: Sim, from: [number, number], to: [number, number], target: Region): Path {
  const ic = sim.interCity;
  const direct = fastDist(from[0], from[1], to[0], to[1]);
  if (direct < 4000) return localPath(sim, from, to, target.state === 'ACTIVE');
  let coarse: Path | null = null;
  let a = -1, b = -1;
  if (ic.nodeCount) {
    a = ic.nearestNode(from[0], from[1], 15000);
    b = ic.nearestNode(to[0], to[1], 15000);
    if (a >= 0 && b >= 0 && a !== b) coarse = ic.route(a, b);
  }
  if (!coarse) return localPath(sim, from, to, target.state === 'ACTIVE');
  const onRamp: [number, number] = [ic.lng[a], ic.lat[a]];
  const offRamp: [number, number] = [ic.lng[b], ic.lat[b]];
  const leg1 = localPath(sim, from, onRamp, true);
  const leg3 = localPath(sim, offRamp, to, target.state === 'ACTIVE');
  return joinPaths([leg1, coarse, leg3], 15);
}

/** Street route when both ends are on the loaded graph, otherwise a straight drive. */
function localPath(sim: Sim, from: [number, number], to: [number, number], onGraph: boolean): Path {
  const g = sim.router.graph;
  if (g && onGraph) {
    const s = g.nearestNode(from[0], from[1], 400);
    const d = g.nearestNode(to[0], to[1], 400);
    if (s >= 0 && d >= 0) {
      const p = sim.router.route(from, s, d, to, MODE.DRIVE);
      if (p) return p;
    }
  }
  return straightPath(from, to, 14);
}

/** A migrating household reaches its destination. */
export function arriveHousehold(sim: Sim, hh: Household) {
  const target = hh.targetRegion != null ? sim.regions.get(hh.targetRegion) : undefined;
  const members = [...hh.members].map((id) => sim.persons.get(id)!).filter(Boolean);
  hh.migrating = false;
  if (target && target.state === 'ACTIVE' && target.detail) {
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
      homeId = sim.findHome(lead ? [lead.x, lead.y] : target.center, 30000, target.id)?.id ?? null;
    }
    sim.setHome(hh, homeId);
    for (const m of members) {
      m.regionId = homeId != null ? sim.buildings.get(homeId)!.regionId : target.id;
      m.homeId = homeId;
      m.path = null;
      m.at = homeId;
      m.state = 'AT_HOME';
      m.migrationTargetRegion = null;
      m.unemployedMonths = 0;
      m.homePressure = 0;
      m.searchCooldown = 0;
      if (homeId != null) {
        const b = sim.buildings.get(homeId)!;
        m.x = b.cx;
        m.y = b.cy;
      }
      sim.ensureAssignments(m);
    }
    return;
  }
  // Into the wider world: hand them to the destination's cohort.
  const r = target ?? sim.regions.get(members[0]?.regionId ?? -1);
  if (!r) return;
  const today = sim.clock.day;
  for (const m of members) {
    addPersonToCohort(r, m, today);
    sim.removePerson(m);
  }
  r.households += 1;
  if (r.state === 'UNLOADED') r.state = 'AGGREGATE';
  r.everPopulated = true;
}

/** Distribute an aggregate region's emigrants over destinations by pull. */
export function distributeAggregate(sim: Sim, from: Region, packet: Int32Array, rng: Rng) {
  const n = cohortPop(packet);
  if (!n) return;
  const ws = pullWeights(sim, from);
  if (!ws.length) {
    addPacket(from.cohort, packet);
    return;
  }
  // Keep a handful of destinations, sampled by weight.
  ws.sort((a, b) => b.w - a.w);
  const top = ws.slice(0, Math.max(1, Math.min(6, Math.ceil(n / 3))));
  const parts = splitPacket(packet, top.map((x) => x.w), rng);
  for (let k = 0; k < top.length; k++) {
    const part = parts[k];
    const cnt = cohortPop(part);
    if (!cnt) continue;
    const to = top[k].r;
    recordFlow(sim, from.id, to.id, cnt);
    if (to.state === 'ACTIVE' && to.detail) spawnArrivals(sim, to, part, from, rng);
    else {
      addPacket(to.cohort, part);
      to.households = Math.round(cohortAdults(to.cohort) / 1.85);
      if (to.state === 'UNLOADED') to.state = 'AGGREGATE';
      to.everPopulated = true;
    }
  }
  from.households = Math.round(cohortAdults(from.cohort) / 1.85);
}

/** Aggregate emigrants reaching an ACTIVE region become individuals arriving from the direction they came. */
function spawnArrivals(sim: Sim, to: Region, packet: Int32Array, from: Region, rng: Rng) {
  const c = to.center, f = from.center;
  const dx = f[0] - c[0], dy = f[1] - c[1];
  const half = (to.bbox[2] - to.bbox[0]) / 2;
  const k = half / Math.max(Math.abs(dx), Math.abs(dy), 1e-9);
  const edge: [number, number] = [c[0] + dx * Math.min(1, k), c[1] + dy * Math.min(1, k)];
  const people = placeFamilies(sim, to, familiesFromCohort(packet, rng), rng, edge);
  if (sim.isFast()) return;
  for (const p of people) {
    if (p.homeId == null) continue;
    const home = sim.buildings.get(p.homeId)!;
    p.path = localPath(sim, edge, home.pos, true);
    p.departT = sim.now;
    p.pathIdx = 0;
    p.pathTarget = home.id;
    p.at = null;
    p.state = 'COMMUTING';
  }
}
