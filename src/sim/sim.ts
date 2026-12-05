/**
 * The simulation: owns the world (regions, buildings, graphs) and every person.
 * Runs on a fixed timestep (one sim minute) driven by the worker loop; above the movement
 * speed limit it switches to day steps and agents teleport to their goals.
 * Talks to the main thread only through `post`.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import type { AnyMsg, BuildingInfo, ClockMsg, PersonInfo, PersonRef, RegionInfo, RegionsMsg, StatsMsg } from '../shared/messages';
import { KIND_NAMES, ROLE, STAGES, STATES, type RegionSimPayload, type TilePayload } from '../shared/types';
import { pathPos, Router } from '../path/router';
import { Building, buildingsFromPayload } from '../world/buildings';
import { InterCityGraph } from '../world/interCity';
import { emptyStats, type Region } from '../world/region';
import { RegionManager, type View } from '../world/regionManager';
import { MODE, RoadGraph } from '../world/roadGraph';
import { GridIndex } from '../world/spatialIndex';
import {
  addCohortStages, addPersonToCohort, BINS, binOf, cohortPop, COHORT_SIZE, hydrate, placeFamilies, regionPop, stepAggregate,
} from './aggregate';
import { Clock, DAY, YEAR_DAYS } from './clock';
import { Household } from './household';
import { ensureAssignments, monthlyCheck, movingUnit } from './lifecycle';
import { arriveHousehold, distributeAggregate, relocate } from './migration';
import { familyName, firstName, namesAt, pickPool, surnameFor, type NameMix } from './names';
import { Person, stageFor, type DeadRecord } from './person';
import { Rng } from './rng';
import { goalFor } from './schedule';
import { classifyAs } from '../data/tags';
import { startTally, summarize, type Tally } from './summary';

type Post = (msg: AnyMsg, transfer?: Transferable[]) => void;

interface Flow {
  from: number;
  to: number;
  count: number;
  last: number;
}

interface CreateSpec {
  sex: 'M' | 'F';
  birthDay: number;
  first: string;
  last: string;
  household: Household;
  at: number | null;
  pos: [number, number];
  regionId: number;
}

interface RoleIndex {
  home: GridIndex;
  work: GridIndex;
  school: GridIndex;
  leisure: GridIndex;
}

const SAVE_FORMAT = 'world-sim';

export class Sim {
  rng: Rng;
  clock = new Clock(CONFIG.startYear);
  persons = new Map<number, Person>();
  alive: Person[] = [];
  households = new Map<number, Household>();
  buildings = new Map<number, Building>();
  graveyard = new Map<number, DeadRecord>();
  regions: RegionManager;
  router = new Router();
  interCity = new InterCityGraph();
  private roleIdx: RoleIndex | null = null;
  nextPersonId = 1;
  nextHouseholdId = 1;
  followId: number | null = null;
  flows = new Map<string, Flow>();
  yearBirths = 0;
  yearDeaths = 0;
  lastYearBirths = 0;
  lastYearDeaths = 0;
  worldHistory: { year: number; pop: number }[] = [];
  lagging = false;
  private lastDay = 0;
  private graphDirty = false;
  private indexDirty = false;
  private aggBuckets: number[][] = [];
  seed: number;
  /** False until a world is created or loaded: no regions load, nothing runs. */
  started = false;
  /** Time stands still until the regions requested at start have loaded. */
  holding = false;
  private holdSince = 0;
  /** A new world's clock is set to the real time when it first runs. */
  private fresh = false;
  /** Sim seconds of a year skip still to run, and its size. */
  skipLeft = 0;
  skipTotal = 0;
  /** Counts what happens during a year skip, for the summary at the end. */
  tally: Tally | null = null;

  constructor(public post: Post, seed = CONFIG.seed) {
    this.seed = seed;
    this.rng = new Rng(seed);
    this.regions = new RegionManager(this);
    this.clock.speed = CONFIG.speed.default;
    this.lastDay = this.clock.day;
  }

  /** Sim time including the part of a step not yet run (for smooth interpolation). */
  get now() {
    return this.clock.t + this.clock.acc;
  }
  /** Day steps with no travel: only while skipping years. */
  isFast() {
    return this.skipLeft > 0;
  }

  // =====================================================================
  // People, households, assignments
  // =====================================================================

  createPerson(s: CreateSpec): Person {
    const p = new Person(this.nextPersonId++, s.sex, s.birthDay);
    p.first = s.first;
    p.last = s.last;
    p.lifeStage = stageFor(p.ageYears(this.clock.day));
    p.regionId = s.regionId;
    p.at = s.at;
    p.x = s.pos[0];
    p.y = s.pos[1];
    s.household.members.add(p.id);
    p.householdId = s.household.id;
    p.homeId = s.household.homeId;
    if (p.homeId != null) {
      const b = this.buildings.get(p.homeId);
      if (b) p.regionId = b.regionId;
    }
    p.slot = this.alive.length;
    this.alive.push(p);
    this.persons.set(p.id, p);
    const r = this.regions.get(p.regionId);
    if (r) r.everPopulated = true;
    return p;
  }

  /** Take a person out of the simulation (death, or handed to an aggregate cohort). */
  removePerson(p: Person) {
    this.removeFromHousehold(p);
    this.setJob(p, null);
    this.setSchool(p, null);
    const last = this.alive.pop()!;
    if (last !== p) {
      this.alive[p.slot] = last;
      last.slot = p.slot;
    }
    p.slot = -1;
    this.persons.delete(p.id);
    if (this.followId === p.id) this.followId = null;
  }

  newHousehold(): Household {
    const h = new Household(this.nextHouseholdId++);
    this.households.set(h.id, h);
    return h;
  }

  private removeFromHousehold(p: Person) {
    if (p.householdId == null) return;
    const hh = this.households.get(p.householdId);
    p.householdId = null;
    if (!hh) return;
    hh.members.delete(p.id);
    if (hh.members.size === 0) {
      if (hh.reservedHome != null) {
        const b = this.buildings.get(hh.reservedHome);
        if (b) b.reserved = Math.max(0, b.reserved - 1);
        this.touchFree(b);
        hh.reservedHome = null;
      }
      this.setHome(hh, null);
      this.households.delete(hh.id);
    }
  }

  setHome(hh: Household, id: number | null) {
    if (hh.homeId != null) {
      const b = this.buildings.get(hh.homeId);
      if (b && b.households.delete(hh.id)) {
        const r = this.regions.get(b.regionId);
        if (r) r.occHomes--;
      }
      this.touchFree(b);
    }
    hh.homeId = id;
    let regionId: number | null = null;
    if (id != null) {
      const b = this.buildings.get(id);
      if (b) {
        b.households.add(hh.id);
        regionId = b.regionId;
        const r = this.regions.get(b.regionId);
        if (r) r.occHomes++;
        this.touchFree(b);
      }
    }
    for (const m of hh.members) {
      const p = this.persons.get(m);
      if (!p) continue;
      p.homeId = id;
      if (regionId != null) p.regionId = regionId;
    }
  }

  moveToHousehold(p: Person, hh: Household) {
    if (p.householdId === hh.id) return;
    this.removeFromHousehold(p);
    hh.members.add(p.id);
    p.householdId = hh.id;
    p.homeId = hh.homeId;
    if (hh.homeId != null) {
      const b = this.buildings.get(hh.homeId);
      if (b) p.regionId = b.regionId;
    }
    p.homePressure = 0;
  }

  /** A group of people sets up a new household in a vacant home. */
  moveUnitToHome(unit: Person[], homeId: number) {
    const hh = this.newHousehold();
    this.setHome(hh, homeId);
    for (const m of unit) this.moveToHousehold(m, hh);
  }

  setJob(p: Person, id: number | null) {
    if (p.workId === id) return;
    if (p.workId != null) {
      const b = this.buildings.get(p.workId);
      if (b && b.workers.delete(p.id)) {
        const r = this.regions.get(b.regionId);
        if (r) r.occJobs--;
      }
      this.touchFree(b);
    }
    p.workId = id;
    if (id != null) {
      const b = this.buildings.get(id);
      if (b) {
        b.workers.add(p.id);
        const r = this.regions.get(b.regionId);
        if (r) r.occJobs++;
        this.touchFree(b);
      } else p.workId = null;
    }
  }

  setSchool(p: Person, id: number | null) {
    if (p.schoolId === id) return;
    if (p.schoolId != null) {
      const b = this.buildings.get(p.schoolId);
      b?.students.delete(p.id);
      this.touchFree(b);
    }
    p.schoolId = id;
    if (id != null) {
      const b = this.buildings.get(id);
      if (b) {
        b.students.add(p.id);
        this.touchFree(b);
      } else p.schoolId = null;
    }
  }

  ensureAssignments(p: Person) {
    ensureAssignments(this, p);
  }

  homePos(p: Person): [number, number] {
    const b = p.homeId != null ? this.buildings.get(p.homeId) : undefined;
    return b ? b.pos : [p.x, p.y];
  }

  // =====================================================================
  // Spatial queries
  // =====================================================================

  private bpos = (id: number): [number, number] => {
    const b = this.buildings.get(id);
    return b ? [b.cx, b.cy] : [0, 0];
  };

  /** The local name pools of a region (by its own location, so names fit the place). */
  nameMix(r: Region): NameMix {
    return (r.names ??= namesAt(...r.center));
  }

  findHome(pos: [number, number], radius: number, regionId?: number): Building | null {
    if (!this.roleIdx) return null;
    let room = false;
    for (const r of this.regions.active()) if (r.detail && r.homeCap - r.occHomes > 0 && (regionId == null || r.id === regionId)) room = true;
    if (!room) return null;
    const ids = this.roleIdx.home.kNearest(pos[0], pos[1], radius, 6, this.bpos, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.homesFree > 0 && (regionId == null || b.regionId === regionId);
    });
    return ids.length ? this.buildings.get(ids[this.rng.int(ids.length)])! : null;
  }

  findJob(lng: number, lat: number): Building | null {
    if (!this.roleIdx) return null;
    let room = false;
    for (const r of this.regions.active()) if (r.detail && r.jobCap - r.occJobs > 0) room = true;
    if (!room) return null;
    const ids = this.roleIdx.work.kNearest(lng, lat, CONFIG.life.jobRadius, 5, this.bpos, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.jobsFree > 0;
    });
    return ids.length ? this.buildings.get(ids[this.rng.int(ids.length)])! : null;
  }

  findSchool(lng: number, lat: number): Building | null {
    if (!this.roleIdx) return null;
    // Building ids can be negative (Overture footprints), so no -1 "not found" sentinel here.
    const [id] = this.roleIdx.school.kNearest(lng, lat, CONFIG.life.schoolRadius, 1, this.bpos, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.seatsFree > 0;
    });
    return id != null ? this.buildings.get(id)! : null;
  }

  leisureNear(homeId: number): number[] {
    const b = this.buildings.get(homeId);
    if (!b || !this.roleIdx) return [];
    if (!b.leisureNear) b.leisureNear = this.roleIdx.leisure.kNearest(b.cx, b.cy, CONFIG.life.leisureRadius, 8, this.bpos);
    return b.leisureNear;
  }

  // =====================================================================
  // Regions: activation, deactivation, inter-city tiles
  // =====================================================================

  /** Rebuild the stitched street graph and indexes from every ACTIVE region with detail. */
  private rebuildWorld() {
    this.graphDirty = false;
    const roads = this.regions.active().filter((r) => r.detail && r.roads).map((r) => r.roads!);
    const g = RoadGraph.build(roads, CONFIG.walkSpeed);
    this.router.setGraph(g);
    for (const b of this.buildings.values()) {
      b.node = g.nearestNode(b.cx, b.cy, 1000);
      b.leisureNear = null;
    }
    this.rebuildIndex();
  }

  /**
   * Spatial indexes of homes, jobs and schools with room (so a search never wades through full
   * buildings), and of leisure places.
   */
  private rebuildIndex() {
    this.indexDirty = false;
    const g = this.router.graph;
    const lat0 = g?.nodeCount ? g.lat[0] : 52;
    const idx: RoleIndex = {
      home: new GridIndex(0.004, lat0),
      work: new GridIndex(0.004, lat0),
      school: new GridIndex(0.01, lat0),
      leisure: new GridIndex(0.004, lat0),
    };
    this.roleIdx = idx;
    for (const b of this.buildings.values()) {
      b.leisureNear = null;
      b.freeFlags = 0;
      this.touchFree(b);
      if (b.roles & ROLE.LEISURE) idx.leisure.insert(b.id, b.cx, b.cy);
    }
  }

  /** Keep a building's place in the vacancy indexes in step with its occupancy. */
  touchFree(b: Building | undefined) {
    const idx = this.roleIdx;
    if (!b || !idx) return;
    const want =
      (b.has(ROLE.HOME) && b.homesFree > 0 ? 1 : 0) | (b.has(ROLE.WORK) && b.jobsFree > 0 ? 2 : 0) | (b.has(ROLE.SCHOOL) && b.seatsFree > 0 ? 4 : 0);
    const diff = want ^ b.freeFlags;
    if (!diff) return;
    const grids: [number, GridIndex][] = [[1, idx.home], [2, idx.work], [4, idx.school]];
    for (const [f, g] of grids) {
      if (!(diff & f)) continue;
      if (want & f) g.insert(b.id, b.cx, b.cy);
      else g.remove(b.id, b.cx, b.cy);
    }
    b.freeFlags = want;
  }

  onRegionData(payload: RegionSimPayload) {
    if (!this.started) {
      // A download that finished after the world was cleared.
      this.post({ type: 'regionDeactivated', id: payload.regionId });
      return;
    }
    const r = this.regions.getOrCreate(payload.regionId);
    r.loading = false;
    const stale = !r.pinned && performance.now() - r.lastWanted > CONFIG.demoteGraceSec * 1000 + 2000;
    if (stale || r.detail) {
      if (!r.detail) this.post({ type: 'regionDeactivated', id: r.id });
      return;
    }
    const list = buildingsFromPayload(r.id, payload.buildings);
    r.buildingIds = [];
    let homeCap = 0, jobCap = 0, schoolCap = 0;
    for (const b of list) {
      if (this.buildings.has(b.id)) continue;
      this.buildings.set(b.id, b);
      r.buildingIds.push(b.id);
      homeCap += b.homeCap;
      jobCap += b.jobCap;
      schoolCap += b.schoolCap;
    }
    r.roads = payload.roads;
    r.homeCap = homeCap;
    r.jobCap = jobCap;
    r.schoolCap = schoolCap;
    r.capKnown = true;
    r.occHomes = 0;
    r.occJobs = 0;
    r.state = 'ACTIVE';
    this.regions.activeChanged();
    r.detail = true;
    this.regions.touchCapacity(r);
    this.reattach(r);
    this.rebuildWorld();
    const people = hydrate(this, r);
    // They appear wherever their routine has them right now: at work, at school, at home.
    this.settle(people);
    const n = people.length;
    if (n) r.everPopulated = true;
    this.post({ type: 'regionActivated', id: r.id, bbox: r.bbox, label: r.label, hydrated: n, buildings: list.length });
  }

  /** Re-link people to a region's freshly loaded buildings (after loading a saved world). */
  private reattach(r: Region) {
    const mine = new Set(r.buildingIds);
    for (const hh of this.households.values()) {
      if (hh.homeId != null && mine.has(hh.homeId)) {
        const b = this.buildings.get(hh.homeId)!;
        if (!b.households.has(hh.id)) {
          b.households.add(hh.id);
          r.occHomes++;
        }
      }
      if (hh.reservedHome != null && mine.has(hh.reservedHome)) this.buildings.get(hh.reservedHome)!.reserved++;
    }
    for (const p of this.alive) {
      if (p.workId != null && mine.has(p.workId)) {
        const b = this.buildings.get(p.workId)!;
        if (!b.workers.has(p.id)) {
          b.workers.add(p.id);
          r.occJobs++;
        }
      }
      if (p.schoolId != null && mine.has(p.schoolId)) this.buildings.get(p.schoolId)!.students.add(p.id);
    }
  }

  deactivateRegion(r: Region) {
    const today = this.clock.day;
    const inRegion = (id: number | null) => id != null && this.buildings.get(id)?.regionId === r.id;
    const leaving: Person[] = [];
    const incoming = new Set<Household>();
    for (const p of this.alive) {
      if (p.state === 'MIGRATING') {
        if (p.migrationTargetRegion === r.id && p.householdId != null) {
          const hh = this.households.get(p.householdId);
          if (hh) incoming.add(hh);
        }
        continue;
      }
      if (p.regionId === r.id) {
        leaving.push(p);
        continue;
      }
      if (inRegion(p.workId)) this.setJob(p, null);
      if (inRegion(p.schoolId)) this.setSchool(p, null);
      if (inRegion(p.leisureId)) p.leisureId = null;
      if (inRegion(p.at)) p.at = null;
    }
    const hhs = new Set<number>();
    for (const p of leaving) {
      if (p.householdId != null) hhs.add(p.householdId);
      addPersonToCohort(r, p, today);
      this.removePerson(p);
    }
    r.households += hhs.size;
    for (const id of r.buildingIds) this.buildings.delete(id);
    r.buildingIds = [];
    r.roads = null;
    r.detail = false;
    r.loading = false;
    r.state = 'AGGREGATE';
    this.regions.activeChanged();
    r.occHomes = 0;
    r.occJobs = 0;
    r.residents = 0;
    for (const hh of incoming) arriveHousehold(this, hh);
    this.graphDirty = true;
    this.rebuildWorld();
    this.post({ type: 'regionDeactivated', id: r.id });
  }

  onTileData(t: TilePayload) {
    this.interCity.addTile(t);
    this.regions.addPlaces(t.tileId, t.places);
    this.regions.tileArrived(t.tileId);
  }

  // =====================================================================
  // The loop
  // =====================================================================

  /** Advance by real milliseconds (called by the worker loop). */
  tick(realMs: number) {
    if (!this.started) return;
    if (this.interCity.dirty) this.interCity.rebuild();
    if (this.graphDirty) this.rebuildWorld();
    else if (this.indexDirty) this.rebuildIndex();
    if (this.holding) {
      // The region manager requests regions once a second; wait for that, then for every download.
      if (performance.now() - this.holdSince < 1500 || this.anyLoading()) return;
      this.holding = false;
      if (this.fresh) {
        this.fresh = false;
        const c = Clock.at(new Date());
        c.speed = this.clock.speed;
        c.paused = this.clock.paused;
        this.clock = c;
        this.lastDay = c.day;
      }
    }
    // No time passes while any region is still loading (moving the camera to new ground included).
    if (this.anyLoading()) return;
    if (this.skipLeft > 0) {
      const t0 = this.clock.t;
      this.advance(this.skipLeft, CONFIG.skipBudgetMs);
      this.skipLeft -= this.clock.t - t0;
      if (this.skipLeft <= 0) this.endSkip();
    } else if (!this.clock.paused) this.advance((realMs / 1000) * this.clock.speed, 12);
    if (!this.isFast()) this.router.process(CONFIG.routeBudgetMs, (job, path) => this.onRoute(job.personId, job.target, path));
  }

  private anyLoading() {
    for (const r of this.regions.all()) if (r.loading && !r.detail) return true;
    return false;
  }

  /** Jump ahead: life, births, deaths and migration run on day steps; travel is skipped. */
  beginSkip(simSeconds: number) {
    if (!(simSeconds > 0)) return;
    if (!this.isFast()) {
      this.tally = startTally(this);
      // Everyone in transit gets where they were going; migrations complete.
      this.skipLeft = simSeconds;
      this.router.filterQueue(() => false);
      for (const hh of [...this.households.values()]) if (hh.migrating) arriveHousehold(this, hh);
      for (const p of this.alive) {
        p.routePending = false;
        if (p.path) this.arrive(p);
      }
    }
    this.skipLeft = simSeconds;
    this.skipTotal = simSeconds;
  }

  endSkip() {
    if (!(this.skipTotal > 0)) return;
    this.skipLeft = 0;
    this.skipTotal = 0;
    if (this.tally) {
      this.post(summarize(this, this.tally));
      this.tally = null;
    }
    // Resume from wherever the routine says everyone is now.
    this.settle(this.alive);
  }

  /** Put people straight where their routine has them at this moment. */
  settle(people: Iterable<Person>) {
    const c = this.clock;
    for (const p of people) {
      if (p.state === 'MIGRATING' || this.dormant(p)) continue;
      const goal = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
      const b = goal.b != null ? this.buildings.get(goal.b) : undefined;
      if (b) this.teleport(p, b, goal.state);
      else p.state = goal.state;
    }
  }

  /** Advance the sim by `simSeconds`, spending at most `budgetMs` of CPU. */
  advance(simSeconds: number, budgetMs = Infinity) {
    const t0 = performance.now();
    const c = this.clock;
    this.lagging = false;
    if (!this.isFast()) {
      c.acc += simSeconds;
      const step = CONFIG.stepSeconds;
      while (c.acc >= step) {
        c.t += step;
        c.acc -= step;
        this.checkDay();
        this.minuteStep();
        if (performance.now() - t0 > budgetMs) {
          // Can't keep up: drop the backlog rather than spiral.
          c.acc = Math.min(c.acc, step);
          this.lagging = true;
          break;
        }
      }
    } else {
      let left = simSeconds;
      while (left > 0) {
        const toNextDay = DAY - (c.t % DAY);
        const dt = Math.min(left, toNextDay);
        c.t += dt;
        left -= dt;
        this.checkDay();
        if (performance.now() - t0 > budgetMs && left > 0) {
          this.lagging = true;
          break;
        }
      }
    }
  }

  private checkDay() {
    const d = this.clock.day;
    while (this.lastDay < d) {
      this.lastDay++;
      this.dayStep(this.lastDay);
    }
  }

  private dormant(p: Person) {
    const r = this.regions.get(p.regionId);
    return !r || !r.detail;
  }

  private minuteStep() {
    const c = this.clock;
    const minute = c.minuteOfDay, day = c.day, weekend = c.weekend, now = c.t;
    if (minute % 60 === 30) this.rehomeHomeless();
    const g = this.router.graph;
    for (let i = 0; i < this.alive.length; i++) {
      const p = this.alive[i];
      if (p.state === 'MIGRATING') {
        if (p.path && now >= p.departT + p.path.total && p.householdId != null) {
          const hh = this.households.get(p.householdId);
          if (hh?.migrating) {
            arriveHousehold(this, hh);
            if (this.alive[i] !== p) i--;
          }
        }
        continue;
      }
      if (p.path) {
        if (now < p.departT + p.path.total) continue;
        this.arrive(p);
      }
      if (p.routePending || this.dormant(p)) continue;
      const goal = goalFor(this, p, minute, day, weekend);
      if (goal.b == null || goal.b === p.at) {
        p.state = goal.state;
        continue;
      }
      const to = this.buildings.get(goal.b);
      if (!to) {
        p.state = goal.state;
        continue;
      }
      const from = p.at != null ? this.buildings.get(p.at) : undefined;
      const src = from && from.node >= 0 ? from.node : g ? g.nearestNode(p.x, p.y, 1500) : -1;
      if (src < 0 || to.node < 0) {
        this.teleport(p, to, goal.state);
        continue;
      }
      const fromPos: [number, number] = from ? from.pos : [p.x, p.y];
      const far = fastDist(fromPos[0], fromPos[1], to.cx, to.cy) > 1200;
      const mode = p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED' ? (far ? MODE.DRIVE : MODE.WALK) : MODE.WALK;
      this.router.enqueue({ personId: p.id, from: fromPos, to: to.pos, srcNode: src, dstNode: to.node, mode, target: goal.b });
      p.routePending = true;
      p.pendingTarget = goal.b;
    }
  }

  private arrive(p: Person) {
    const path = p.path!;
    p.path = null;
    const b = p.pathTarget != null ? this.buildings.get(p.pathTarget) : undefined;
    p.at = b ? b.id : null;
    if (b) {
      p.x = b.cx;
      p.y = b.cy;
    } else {
      p.x = path.pts[path.pts.length - 2];
      p.y = path.pts[path.pts.length - 1];
    }
  }

  private teleport(p: Person, b: Building, state: Person['state']) {
    p.at = b.id;
    p.x = b.cx;
    p.y = b.cy;
    p.state = state;
    p.path = null;
  }

  private onRoute(personId: number, target: number, path: import('../path/router').Path | null) {
    const p = this.persons.get(personId);
    if (!p || !p.routePending || p.pendingTarget !== target || p.state === 'MIGRATING') return;
    p.routePending = false;
    const b = this.buildings.get(target);
    if (!b) return;
    if (!path) {
      this.teleport(p, b, p.state);
      return;
    }
    p.path = path;
    p.departT = this.clock.t;
    p.pathIdx = 0;
    p.pathTarget = target;
    p.at = null;
    p.state = 'COMMUTING';
  }

  /**
   * Homeless adults (with their partner and children) take a free home nearby, or else set off for a
   * town with room. Runs every sim hour, and daily during a year skip.
   */
  private rehomeHomeless() {
    const seen = new Set<number>();
    const full = new Set<number>();
    const stranded = new Map<number, Person[][]>();
    for (const p of this.alive) {
      if (p.homeId != null || p.state === 'MIGRATING' || seen.has(p.id) || this.dormant(p)) continue;
      if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
      const unit = movingUnit(this, p);
      for (const m of unit) seen.add(m.id);
      if (!full.has(p.regionId)) {
        const home = this.findHome([p.x, p.y], CONFIG.life.homeRadius);
        if (home) {
          this.moveUnitToHome(unit, home.id);
          for (const m of unit) this.ensureAssignments(m);
          continue;
        }
        full.add(p.regionId);
      }
      let list = stranded.get(p.regionId);
      if (!list) stranded.set(p.regionId, (list = []));
      list.push(unit);
    }
    for (const [rid, units] of stranded) {
      const r = this.regions.get(rid);
      if (r) relocate(this, units, r, r.center);
    }
  }

  private dayStep(day: number) {
    this.rehomeHomeless();
    // Each person gets a life-cycle check about once a month, spread over the days.
    for (let i = day % 30; i < this.alive.length; i += 30) {
      const p = this.alive[i];
      if (!this.dormant(p)) monthlyCheck(this, p);
    }
    const doy = day % YEAR_DAYS;
    if (doy % 30 === 0 || !this.aggBuckets.length) this.rebuildAggBuckets();
    const bucket = this.aggBuckets[doy];
    if (bucket) {
      for (const id of bucket) {
        const r = this.regions.get(id);
        if (!r || r.state === 'ACTIVE') continue;
        const packet = stepAggregate(this, r, this.rng);
        if (packet) distributeAggregate(this, r, packet, this.rng);
      }
    }
    if (doy === 0) this.rollYear();
  }

  private rebuildAggBuckets() {
    const b: number[][] = Array.from({ length: YEAR_DAYS }, () => []);
    for (const r of this.regions.all()) {
      if (r.state === 'ACTIVE') continue;
      if (cohortPop(r.cohort) > 0) b[r.id % YEAR_DAYS].push(r.id);
    }
    this.aggBuckets = b;
  }

  private rollYear() {
    this.countResidents();
    let world = 0;
    for (const r of this.regions.all()) {
      const pop = regionPop(r);
      world += pop;
      r.lastYear = r.stats;
      r.stats = emptyStats();
      if (r.everPopulated) {
        r.popHistory.push(pop);
        if (r.popHistory.length > 300) r.popHistory.shift();
      }
      r.popLastYear = pop;
    }
    for (const p of this.alive) if (p.state === 'MIGRATING') world++;
    for (const [k, f] of this.flows) {
      f.last = f.count;
      f.count = 0;
      if (!f.last) this.flows.delete(k);
    }
    this.lastYearBirths = this.yearBirths;
    this.lastYearDeaths = this.yearDeaths;
    this.yearBirths = 0;
    this.yearDeaths = 0;
    this.worldHistory.push({ year: this.clock.simYear - 1, pop: world });
    if (this.worldHistory.length > 500) this.worldHistory.shift();
  }

  countResidents() {
    for (const r of this.regions.all()) r.residents = 0;
    for (const p of this.alive) {
      if (p.state === 'MIGRATING') continue;
      const r = this.regions.get(p.regionId);
      if (r) r.residents++;
    }
  }

  // =====================================================================
  // Speed / mode switches
  // =====================================================================

  setSpeed(v: number) {
    const { min, max } = CONFIG.speed;
    this.clock.speed = Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : CONFIG.speed.default;
  }

  // =====================================================================
  // User actions
  // =====================================================================

  /**
   * People appear exactly where the click was, each with the nearest free home, then follow their
   * routine. Whoever finds no home here sets off for nearby towns with room.
   */
  spawn(m: { lng: number; lat: number; buildingId?: number; age?: number; sex?: 'M' | 'F'; count?: number }) {
    const r = this.regions.at(m.lng, m.lat);
    if (!r.detail) {
      this.toast('Region not loaded', 'warn');
      return;
    }
    const rng = this.rng;
    const n = Math.max(1, Math.round(m.count ?? 1));
    const ids: number[] = [];
    const unhoused: Person[][] = [];
    let full = false;
    for (let i = 0; i < n; i++) {
      const sex = m.sex ?? (rng.chance(0.5) ? 'M' : 'F');
      const age = m.age ?? Math.round(rng.range(18, 45));
      const pool = pickPool(rng, this.nameMix(r));
      let home: Building | null = null;
      if (m.buildingId != null) {
        const b = this.buildings.get(m.buildingId);
        if (b && b.has(ROLE.HOME) && b.homesFree > 0) home = b;
      }
      if (!home && !full) {
        home = this.findHome([m.lng, m.lat], CONFIG.life.homeRadius);
        // Once nothing is left nearby, don't search again for everyone after.
        if (!home) full = true;
      }
      const hh = this.newHousehold();
      if (home) this.setHome(hh, home.id);
      // A small scatter so a crowd doesn't draw as one dot.
      const s = n > 1 ? 0.00005 * Math.sqrt(n) : 0;
      const p = this.createPerson({
        sex,
        birthDay: this.clock.day - age * YEAR_DAYS - rng.int(YEAR_DAYS),
        first: firstName(rng, sex, pool),
        last: surnameFor(familyName(rng, pool), sex),
        household: hh,
        at: null,
        pos: [m.lng + rng.range(-s, s), m.lat + rng.range(-s, s) * 0.7],
        regionId: home ? home.regionId : r.id,
      });
      if (home) this.ensureAssignments(p);
      else unhoused.push([p]);
      ids.push(p.id);
    }
    this.pinIfNew(r);
    if (unhoused.length) {
      // Whoever finds no home here heads for towns with room.
      for (const [p] of relocate(this, unhoused, r, [m.lng, m.lat])) this.ensureAssignments(p);
    }
    this.post({ type: 'spawned', ids });
  }

  /** Families of N people around a point (used by the headless check). */
  seedPeople(m: { n: number; lng: number; lat: number }) {
    const r = this.regions.at(m.lng, m.lat);
    if (!r.detail) {
      this.toast('Region not loaded', 'warn');
      return;
    }
    const rng = this.rng;
    const families: { age: number; sex: 'M' | 'F' }[][] = [];
    let count = 0;
    const a = (lo: number, hi: number) => Math.round(rng.range(lo, hi));
    while (count < m.n) {
      const u = rng.next();
      let f: { age: number; sex: 'M' | 'F' }[];
      if (u < 0.4) {
        const x = a(22, 45);
        f = [{ age: x + a(0, 4), sex: 'M' }, { age: x, sex: 'F' }];
        const kids = rng.int(4);
        for (let k = 0; k < kids; k++) f.push({ age: Math.max(0, Math.min(17, a(0, x - 20))), sex: rng.chance(0.5) ? 'M' : 'F' });
      } else if (u < 0.62) f = [{ age: a(18, 60), sex: rng.chance(0.5) ? 'M' : 'F' }];
      else if (u < 0.75) {
        const x = a(65, 84);
        f = [{ age: x + a(0, 3), sex: 'M' }, { age: x, sex: 'F' }];
      } else if (u < 0.9) {
        const x = a(35, 55);
        f = [{ age: x + a(0, 3), sex: 'M' }, { age: x, sex: 'F' }];
        const kids = 1 + rng.int(3);
        for (let k = 0; k < kids; k++) f.push({ age: a(8, 17), sex: rng.chance(0.5) ? 'M' : 'F' });
      } else {
        const x = a(25, 45);
        f = [{ age: x, sex: rng.chance(0.75) ? 'F' : 'M' }];
        const kids = 1 + rng.int(2);
        for (let k = 0; k < kids; k++) f.push({ age: Math.max(0, a(0, Math.min(17, x - 19))), sex: rng.chance(0.5) ? 'M' : 'F' });
      }
      families.push(f);
      count += f.length;
    }
    const people = placeFamilies(this, r, families, rng, [m.lng, m.lat]);
    this.pinIfNew(r);
    const homeless = people.filter((p) => p.homeId == null).length;
    if (homeless) this.toast(`${homeless} homeless`, 'warn');
    this.post({ type: 'spawned', ids: people.map((p) => p.id).slice(0, 1) });
  }

  private pinIfNew(r: Region) {
    r.pinned = true;
    r.everPopulated = true;
  }

  toast(text: string, kind: 'info' | 'warn' | 'error' = 'info') {
    this.post({ type: 'toast', text, kind });
  }

  setView(v: View) {
    this.regions.view = v;
  }

  // =====================================================================
  // Output to the main thread
  // =====================================================================

  postSnapshot() {
    const n = this.alive.length;
    const pos = new Float64Array(n * 2);
    const meta = new Uint8Array(n);
    const ids = new Int32Array(n);
    const now = this.now;
    const fast = this.isFast();
    const homeOnly = fast;
    const c = this.clock;
    for (let i = 0; i < n; i++) {
      const p = this.alive[i];
      let state = p.state;
      if (p.path) {
        p.pathIdx = pathPos(p.path, now - p.departT, pos, i * 2, p.pathIdx);
      } else {
        let bid = p.at;
        if (fast && !this.dormant(p)) {
          if (homeOnly) bid = p.homeId;
          else {
            const goal = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
            bid = goal.b ?? p.at;
            state = goal.state;
          }
          p.at = bid;
        }
        const b = bid != null ? this.buildings.get(bid) : undefined;
        const jx = (((p.id * 7919) % 97) / 97 - 0.5) * 0.00014;
        const jy = (((p.id * 104729) % 89) / 89 - 0.5) * 0.0001;
        if (b) {
          pos[i * 2] = b.cx + jx;
          pos[i * 2 + 1] = b.cy + jy;
        } else {
          pos[i * 2] = p.x;
          pos[i * 2 + 1] = p.y;
        }
      }
      if (!fast || p.path) {
        p.x = pos[i * 2];
        p.y = pos[i * 2 + 1];
      }
      meta[i] = STAGES.indexOf(p.lifeStage) | (STATES.indexOf(state) << 3);
      ids[i] = p.id;
    }
    let follow: [number, number] | null = null;
    if (this.followId != null) {
      const p = this.persons.get(this.followId);
      if (p) follow = [pos[p.slot * 2], pos[p.slot * 2 + 1]];
    }
    this.post({ type: 'snapshot', t: now, n, pos, meta, ids, follow }, [pos.buffer, meta.buffer, ids.buffer]);
  }

  clockState(): ClockMsg {
    return {
      type: 'clock',
      date: this.clock.format(),
      year: this.clock.year,
      speed: this.clock.speed,
      paused: this.clock.paused,
      holding: this.started && (this.holding || this.anyLoading()),
      starting: this.started && this.holding,
      skip: this.skipLeft > 0 ? { done: 1 - this.skipLeft / this.skipTotal, years: Math.round(this.skipTotal / (365.2425 * DAY)) } : null,
      lagging: this.lagging,
    };
  }

  postClock() {
    this.post(this.clockState());
  }

  postStats() {
    this.countResidents();
    let adults = 0, employed = 0, ageSum = 0, migrating = 0, world = 0, agg = 0, activeN = 0;
    const stages = [0, 0, 0, 0, 0];
    const today = this.clock.day;
    for (const p of this.alive) {
      const age = p.ageYears(today);
      ageSum += age;
      stages[STAGES.indexOf(p.lifeStage)]++;
      if (p.state === 'MIGRATING') migrating++;
      if (p.lifeStage === 'ADULT') {
        adults++;
        if (p.workId != null) employed++;
      }
    }
    let households = this.households.size;
    for (const r of this.regions.all()) {
      world += cohortPop(r.cohort);
      ageSum += addCohortStages(r.cohort, stages);
      if (r.state === 'ACTIVE') activeN++;
      else {
        if (r.state === 'AGGREGATE') agg++;
        households += r.households;
      }
    }
    world += this.alive.length;
    const hits = this.router.hits, total = hits + this.router.misses;
    const msg: StatsMsg = {
      type: 'stats',
      year: this.clock.year,
      activePop: this.alive.length - migrating,
      worldPop: world,
      migrating,
      births: this.yearBirths,
      deaths: this.yearDeaths,
      lastBirths: this.lastYearBirths,
      lastDeaths: this.lastYearDeaths,
      employment: adults ? employed / adults : 0,
      avgAge: world ? ageSum / world : 0,
      households,
      activeRegions: activeN,
      aggregateRegions: agg,
      knownRegions: this.regions.size,
      routeQueue: this.router.queued,
      cacheHit: total ? hits / total : 0,
      graphNodes: this.router.graph?.nodeCount ?? 0,
      interCityEdges: this.interCity.edgeCount,
      tiles: this.regions.tilesLoaded.size,
      stages: stages.map(Math.round),
      history: this.worldHistory.slice(-120),
    };
    this.post(msg);
  }

  postRegions() {
    const list: Region[] = [];
    for (const r of this.regions.all()) if (r.state === 'ACTIVE' || r.loading || regionPop(r) > 0) list.push(r);
    const n = list.length;
    const ids = new Int32Array(n), lng = new Float64Array(n), lat = new Float64Array(n);
    const pop = new Float32Array(n), state = new Uint8Array(n), growth = new Float32Array(n);
    const labels: string[] = [];
    const active: RegionsMsg['active'] = [];
    for (let i = 0; i < n; i++) {
      const r = list[i];
      ids[i] = r.id;
      lng[i] = r.placeLng;
      lat[i] = r.placeLat;
      const p = regionPop(r);
      pop[i] = p;
      state[i] = r.loading ? 3 : r.state === 'ACTIVE' ? 2 : r.state === 'AGGREGATE' ? 1 : 0;
      growth[i] = p - r.popLastYear;
      labels.push(r.placeName);
      if (r.state === 'ACTIVE' || r.loading) active.push({ id: r.id, bbox: r.bbox, pinned: r.pinned, loading: r.loading && !r.detail });
    }
    const flows = [...this.flows.values()]
      .map((f) => ({ f, w: f.count + f.last }))
      .sort((a, b) => b.w - a.w)
      .slice(0, 300)
      .map(({ f, w }) => {
        const a = this.regions.get(f.from)!, b = this.regions.get(f.to)!;
        return { from: [a.placeLng, a.placeLat] as [number, number], to: [b.placeLng, b.placeLat] as [number, number], count: w };
      });
    const msg: RegionsMsg = { type: 'regions', n, ids, lng, lat, pop, state, growth, labels, active, flows };
    this.post(msg, [ids.buffer, lng.buffer, lat.buffer, pop.buffer, state.buffer, growth.buffer]);
  }

  // =====================================================================
  // Inspectors
  // =====================================================================

  private bLabel(id: number | null): { id: number; label: string } | undefined {
    if (id == null) return undefined;
    const b = this.buildings.get(id);
    if (!b) return { id, label: 'elsewhere' };
    const kind = KIND_NAMES[b.kind];
    return { id, label: b.name ? `${b.name} (${kind.toLowerCase()})` : kind };
  }

  private ref(id: number): PersonRef {
    const today = this.clock.day;
    const p = this.persons.get(id);
    if (p) return { id, name: p.name, age: p.ageYears(today), alive: true };
    const d = this.graveyard.get(id);
    if (d) return { id, name: d.name, age: Math.floor((d.deathDay - d.birthDay) / YEAR_DAYS), alive: false, note: `died ${Clock.dateOf(d.deathDay, this.clock.startYear)}` };
    return { id, name: 'someone', alive: false, note: 'left' };
  }

  personInfo(id: number): PersonInfo | null {
    const today = this.clock.day;
    const p = this.persons.get(id);
    const d = this.graveyard.get(id);
    if (!p && !d) return null;
    const parentIds = p ? p.parentIds : d!.parentIds;
    const childIds = p ? p.childIds : d!.childIds;
    const partnerId = p ? p.partnerId : d!.partnerId;
    const siblings = new Set<number>();
    const grand = new Set<number>();
    for (const pid of parentIds) {
      const par = this.persons.get(pid) ?? this.graveyard.get(pid);
      if (!par) continue;
      for (const c of par.childIds) if (c !== id) siblings.add(c);
      for (const g of par.parentIds) grand.add(g);
    }
    const base: PersonInfo = {
      type: 'personInfo',
      id,
      alive: !!p,
      name: p ? p.name : d!.name,
      sex: p ? p.sex : d!.sex,
      age: p ? p.ageYears(today) : Math.floor((d!.deathDay - d!.birthDay) / YEAR_DAYS),
      born: Clock.dateOf(p ? p.birthDay : d!.birthDay, this.clock.startYear),
      household: [],
      partner: partnerId != null ? this.ref(partnerId) : null,
      parents: parentIds.map((x) => this.ref(x)),
      children: childIds.map((x) => this.ref(x)),
      siblings: [...siblings].map((x) => this.ref(x)),
      grandparents: [...grand].map((x) => this.ref(x)),
      path: null,
      pos: null,
    };
    if (!p) {
      base.died = Clock.dateOf(d!.deathDay, this.clock.startYear);
      return base;
    }
    const r = this.regions.get(p.regionId);
    base.stage = p.lifeStage;
    base.state = p.state;
    base.region = r ? { id: r.id, label: r.label } : undefined;
    base.home = this.bLabel(p.homeId);
    base.work = this.bLabel(p.workId);
    base.school = this.bLabel(p.schoolId);
    const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
    if (hh) base.household = [...hh.members].filter((m) => m !== id).map((m) => this.ref(m));
    base.pos = [p.x, p.y];
    if (p.path) {
      base.path = p.path.pts.slice();
      const left = p.departT + p.path.total - this.now;
      base.eta = left > 0 ? `${Math.max(1, Math.round(left / 60))} min` : 'arriving';
      if (p.state === 'MIGRATING') {
        const t = p.migrationTargetRegion != null ? this.regions.get(p.migrationTargetRegion) : undefined;
        base.destination = t ? `moving to ${t.label}` : 'moving away';
      } else base.destination = this.bLabel(p.pathTarget)?.label;
    } else if (p.routePending) base.destination = `${this.bLabel(p.pendingTarget)?.label ?? ''} (finding a route)`;
    return base;
  }

  regionInfo(id: number): RegionInfo | null {
    const r = this.regions.get(id);
    if (!r) return null;
    this.countResidents();
    const pyramid = new Array(COHORT_SIZE).fill(0);
    for (let i = 0; i < COHORT_SIZE; i++) pyramid[i] = r.cohort[i];
    const today = this.clock.day;
    let households = r.households;
    if (r.state === 'ACTIVE') {
      const hhs = new Set<number>();
      for (const p of this.alive) {
        if (p.regionId !== r.id || p.state === 'MIGRATING') continue;
        pyramid[(p.sex === 'M' ? 0 : BINS) + binOf(p.ageYears(today))]++;
        if (p.householdId != null) hhs.add(p.householdId);
      }
      households += hhs.size;
    }
    const inflows: { label: string; count: number }[] = [];
    const outflows: { label: string; count: number }[] = [];
    for (const f of this.flows.values()) {
      const w = f.count + f.last;
      if (f.to === id) inflows.push({ label: this.regions.get(f.from)?.label ?? '?', count: w });
      if (f.from === id) outflows.push({ label: this.regions.get(f.to)?.label ?? '?', count: w });
    }
    inflows.sort((a, b) => b.count - a.count);
    outflows.sort((a, b) => b.count - a.count);
    return {
      type: 'regionInfo',
      id,
      label: r.label,
      state: r.state,
      pinned: r.pinned,
      loading: r.loading,
      bbox: r.bbox,
      pop: regionPop(r),
      households,
      homeCap: Math.round(r.homeCap),
      jobCap: Math.round(r.jobCap),
      schoolCap: Math.round(r.schoolCap),
      capKnown: r.capKnown,
      occHomes: r.state === 'ACTIVE' ? r.occHomes : r.households,
      occJobs: r.occJobs,
      stats: { ...r.stats },
      lastYear: { ...r.lastYear },
      pyramid,
      history: r.popHistory.slice(-100),
      inflows: inflows.slice(0, 8),
      outflows: outflows.slice(0, 8),
    };
  }

  /** The user corrected a building's type (KIND_REMOVED takes it off the map). */
  setBuildingKind(id: number, kind: number) {
    const b = this.buildings.get(id);
    if (!b) return;
    const cls = classifyAs(kind, b.area);
    const r = this.regions.get(b.regionId);
    if (r) {
      r.homeCap += cls.homeCap - b.homeCap;
      r.jobCap += cls.jobCap - b.jobCap;
      r.schoolCap += cls.schoolCap - b.schoolCap;
      this.regions.version++;
    }
    b.roles = cls.roles;
    b.kind = kind;
    b.homeCap = cls.homeCap;
    b.jobCap = cls.jobCap;
    b.schoolCap = cls.schoolCap;
    // Whoever no longer fits moves out, to the nearest free home / job / school.
    const over = (n: number, cap: number) => Math.max(0, n - cap);
    for (const hid of [...b.households].slice(0, over(b.households.size, b.homeCap))) {
      const hh = this.households.get(hid);
      if (!hh) continue;
      this.setHome(hh, null);
      const home = this.findHome(b.pos, 5000);
      if (home) this.setHome(hh, home.id);
    }
    for (const pid of [...b.workers].slice(0, over(b.workers.size, b.jobCap))) {
      const p = this.persons.get(pid);
      if (p) this.setJob(p, null);
    }
    for (const pid of [...b.students].slice(0, over(b.students.size, b.schoolCap))) {
      const p = this.persons.get(pid);
      if (p) this.setSchool(p, null);
    }
    this.indexDirty = true;
    const info = this.buildingInfo(id);
    if (info) this.post(info);
  }

  buildingInfo(id: number): BuildingInfo | null {
    const b = this.buildings.get(id);
    if (!b) return null;
    const roles: string[] = [];
    if (b.roles & ROLE.HOME) roles.push('Home');
    if (b.roles & ROLE.WORK) roles.push('Workplace');
    if (b.roles & ROLE.SCHOOL) roles.push('School');
    if (b.roles & ROLE.LEISURE) roles.push('Leisure');
    const residents: PersonRef[] = [];
    for (const h of b.households) {
      const hh = this.households.get(h);
      if (!hh) continue;
      for (const m of hh.members) if (residents.length < 30) residents.push(this.ref(m));
    }
    return {
      type: 'buildingInfo',
      id,
      name: b.name,
      kind: b.kind,
      roles,
      area: Math.round(b.area),
      homeCap: b.homeCap,
      households: b.households.size,
      reserved: b.reserved,
      residents,
      jobCap: b.jobCap,
      workers: b.workers.size,
      schoolCap: b.schoolCap,
      students: b.students.size,
      region: this.regions.get(b.regionId)?.label ?? '',
      pos: b.pos,
    };
  }

  // =====================================================================
  // Save / load
  // =====================================================================

  save(): Record<string, unknown> {
    const regions = [];
    for (const r of this.regions.all()) {
      if (!(r.homeCap > 0 || r.everPopulated || r.pinned || r.state === 'ACTIVE')) continue;
      regions.push({
        id: r.id, state: r.state, pinned: r.pinned,
        homeCap: r.homeCap, jobCap: r.jobCap, schoolCap: r.schoolCap, capKnown: r.capKnown,
        placeName: r.placeName, placePop: r.placePop, placeLng: r.placeLng, placeLat: r.placeLat,
        cohort: Array.from(r.cohort), households: r.households,
        stats: r.stats, lastYear: r.lastYear, popHistory: r.popHistory, popLastYear: r.popLastYear,
        everPopulated: r.everPopulated,
      });
    }
    const persons = this.alive.map((p) => ({
      id: p.id, first: p.first, last: p.last, sex: p.sex, birthDay: p.birthDay, regionId: p.regionId,
      homeId: p.homeId, workId: p.workId, schoolId: p.schoolId, householdId: p.householdId,
      partnerId: p.partnerId, parentIds: p.parentIds, childIds: p.childIds, state: p.state,
      x: p.x, y: p.y, at: p.at, unemployedMonths: p.unemployedMonths, homePressure: p.homePressure,
      migrationTargetRegion: p.migrationTargetRegion,
    }));
    const households = [...this.households.values()].map((h) => ({
      id: h.id, members: [...h.members], homeId: h.homeId, migrating: h.migrating,
      targetRegion: h.targetRegion, reservedHome: h.reservedHome,
    }));
    return {
      format: SAVE_FORMAT,
      version: 1,
      seed: this.seed,
      rng: this.rng.state(),
      clock: { t: this.clock.t, acc: this.clock.acc, startYear: this.clock.startYear },
      speed: this.clock.speed,
      nextPersonId: this.nextPersonId,
      nextHouseholdId: this.nextHouseholdId,
      yearBirths: this.yearBirths,
      yearDeaths: this.yearDeaths,
      lastYearBirths: this.lastYearBirths,
      lastYearDeaths: this.lastYearDeaths,
      worldHistory: this.worldHistory,
      regions,
      tiles: [...this.regions.tilesLoaded],
      placesApplied: [...this.regions.placesApplied],
      persons,
      households,
      graveyard: [...this.graveyard.values()].slice(-40000),
      flows: [...this.flows.values()],
    };
  }

  /** Replace the whole world with a saved one. Detail reloads from the IndexedDB cache. */
  load(s: Record<string, any>) {
    if (s.format !== SAVE_FORMAT) throw new Error('Not a World Sim save file.');
    this.reset(s.seed ?? CONFIG.seed);
    this.started = true;
    this.holding = true;
    this.holdSince = performance.now();
    this.rng = new Rng(s.rng);
    this.clock = new Clock(s.clock.startYear ?? CONFIG.startYear);
    this.clock.t = s.clock.t;
    this.clock.acc = s.clock.acc ?? 0;
    this.lastDay = this.clock.day;
    this.nextPersonId = s.nextPersonId;
    this.nextHouseholdId = s.nextHouseholdId;
    this.yearBirths = s.yearBirths ?? 0;
    this.yearDeaths = s.yearDeaths ?? 0;
    this.lastYearBirths = s.lastYearBirths ?? 0;
    this.lastYearDeaths = s.lastYearDeaths ?? 0;
    this.worldHistory = s.worldHistory ?? [];
    for (const t of s.placesApplied ?? []) this.regions.placesApplied.add(t);
    for (const x of s.regions) {
      const r = this.regions.getOrCreate(x.id);
      r.state = x.state;
      this.regions.activeChanged();
      r.pinned = x.pinned;
      r.homeCap = x.homeCap;
      r.jobCap = x.jobCap;
      r.schoolCap = x.schoolCap;
      r.capKnown = x.capKnown;
      r.placeName = x.placeName;
      r.placePop = x.placePop;
      r.placeLng = x.placeLng;
      r.placeLat = x.placeLat;
      r.cohort = Int32Array.from(x.cohort);
      r.households = x.households;
      r.stats = x.stats;
      r.lastYear = x.lastYear;
      r.popHistory = x.popHistory;
      r.popLastYear = x.popLastYear;
      r.everPopulated = x.everPopulated;
      r.detail = false;
      r.lastWanted = performance.now();
      this.regions.touchCapacity(r);
    }
    for (const h of s.households) {
      const hh = new Household(h.id);
      for (const m of h.members) hh.members.add(m);
      hh.homeId = h.homeId;
      hh.migrating = h.migrating;
      hh.targetRegion = h.targetRegion;
      hh.reservedHome = h.reservedHome;
      this.households.set(hh.id, hh);
    }
    for (const x of s.persons) {
      const p = new Person(x.id, x.sex, x.birthDay);
      Object.assign(p, {
        first: x.first, last: x.last, regionId: x.regionId, homeId: x.homeId, workId: x.workId,
        schoolId: x.schoolId, householdId: x.householdId, partnerId: x.partnerId, parentIds: x.parentIds,
        childIds: x.childIds, state: x.state, x: x.x, y: x.y, at: x.at, unemployedMonths: x.unemployedMonths,
        homePressure: x.homePressure, migrationTargetRegion: x.migrationTargetRegion,
      });
      p.lifeStage = stageFor(p.ageYears(this.clock.day));
      p.slot = this.alive.length;
      this.alive.push(p);
      this.persons.set(p.id, p);
    }
    for (const d of s.graveyard ?? []) this.graveyard.set(d.id, d);
    for (const f of s.flows ?? []) this.flows.set(`${f.from}>${f.to}`, f);
    // Trips in progress can't be resumed without their routes: they finish now.
    for (const hh of [...this.households.values()]) if (hh.migrating) arriveHousehold(this, hh);
    // Older saves kept an index into the old speed buttons.
    this.setSpeed(s.speed ?? [1, 2, 5, 10, 50, 100][s.speedIndex ?? 0] ?? CONFIG.speed.default);
    for (const t of s.tiles ?? []) {
      this.regions.tilesRequested.add(t);
      this.post({ type: 'needTile', id: t, bbox: this.regions.tileGrid.bbox(t) });
    }
  }

  /** Empty world. */
  reset(seed = CONFIG.seed) {
    for (const r of this.regions.active()) this.post({ type: 'regionDeactivated', id: r.id });
    this.seed = seed;
    this.rng = new Rng(seed);
    this.clock = Clock.at(new Date());
    this.clock.speed = CONFIG.speed.default;
    this.lastDay = this.clock.day;
    this.holding = false;
    this.fresh = false;
    this.skipLeft = this.skipTotal = 0;
    this.persons.clear();
    this.alive = [];
    this.households.clear();
    this.buildings.clear();
    this.graveyard.clear();
    this.regions.clear();
    this.interCity = new InterCityGraph();
    this.router.setGraph(null);
    this.roleIdx = null;
    this.nextPersonId = 1;
    this.nextHouseholdId = 1;
    this.followId = null;
    this.flows.clear();
    this.yearBirths = this.yearDeaths = this.lastYearBirths = this.lastYearDeaths = 0;
    this.worldHistory = [];
    this.aggBuckets = [];
  }

  /** A new empty world whose start region is pinned. */
  newWorld(center: [number, number], seed = CONFIG.seed) {
    this.reset(seed);
    this.started = true;
    this.holding = true;
    this.fresh = true;
    this.holdSince = performance.now();
    const r = this.regions.at(center[0], center[1]);
    r.pinned = true;
    r.lastWanted = performance.now();
  }

  // =====================================================================
  // Messages from the main thread
  // =====================================================================

  handle(m: AnyMsg) {
    switch (m.type) {
      case 'clear':
        this.reset();
        this.started = false;
        break;
      case 'newWorld':
        this.newWorld(m.center, m.seed);
        break;
      case 'view':
        this.setView({ bbox: m.bbox, zoom: m.zoom, center: m.center });
        break;
      case 'regionData':
        this.onRegionData(m.payload);
        break;
      case 'regionFailed':
        this.regions.loadFailed(m.id, performance.now());
        this.toast(`Region load failed: ${m.reason}`, 'error');
        break;
      case 'tileData':
        this.onTileData(m.payload);
        break;
      case 'tileFailed':
        this.regions.tileFailed(m.id);
        break;
      case 'speed':
        this.setSpeed(m.value);
        break;
      case 'pause':
        this.clock.paused = m.paused;
        break;
      case 'spawn':
        this.spawn(m as never);
        break;
      case 'skip':
        // Bounded only by the dates JavaScript can represent.
        if (this.started && !this.holding) this.beginSkip(this.clock.yearsAhead(Math.max(0, Math.min(270000 - this.clock.year, Math.round(+m.years || 0)))));
        break;
      case 'cancelSkip':
        this.endSkip();
        break;
      case 'inspectPerson': {
        const info = this.personInfo(m.id);
        this.post(info ?? { type: 'personInfo', id: m.id, missing: true });
        break;
      }
      case 'inspectRegion': {
        const id = m.id ?? this.regions.grid.idOf(m.lng, m.lat);
        const info = this.regionInfo(id) ?? this.regionInfo(this.regions.getOrCreate(id).id);
        if (info) this.post(info);
        break;
      }
      case 'inspectBuilding': {
        const info = this.buildingInfo(m.id);
        if (info) this.post(info);
        break;
      }
      case 'setKind':
        this.setBuildingKind(m.id, m.kind);
        break;
      case 'follow':
        this.followId = m.id;
        break;
      case 'pin': {
        const r = this.regions.getOrCreate(m.id);
        r.pinned = m.pinned;
        r.lastWanted = performance.now();
        const info = this.regionInfo(r.id);
        if (info) this.post(info);
        break;
      }
      case 'save':
        this.post({ type: 'saveData', data: this.save(), gen: m.gen });
        break;
      case 'load':
        try {
          this.load(m.data);
          this.post({ type: 'loaded', ok: true });
        } catch (e) {
          this.post({ type: 'loaded', ok: false, reason: (e as Error).message });
        }
        break;
    }
  }
}
