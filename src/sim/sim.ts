/**
 * The simulation: owns the world (regions, buildings, graphs) and every person in it.
 * Everyone is an individual, everywhere, for their whole life (and in the registry after it).
 * People in towns whose streets are loaded are awake: they walk and drive their daily routine on
 * a fixed one-minute step. Everyone else lives on dormant: births, deaths, partners, jobs and
 * moves continue, just without the travel. A year skip runs on day steps.
 * Talks to the main thread only through `post`.
 */
import { CONFIG } from '../config';
import { fastDist, haversine } from '../shared/geo';
import type {
  AnyMsg, BuildingInfo, ClockMsg, DaySegment, FamilyTreeMsg, FavoriteEntry, PersonInfo, PersonRef, RegionInfo, RegionsMsg, StatsMsg,
  EconSummary, FavSummary, PlacePerson, PlaceStatsMsg, StoryLine, TreeNode, WorldStatsMsg,
} from '../shared/messages';
import { KIND_NAMES, ROLE, SECTOR, SECTOR_NAMES, STATES, type RegionSimPayload, type TilePayload } from '../shared/types';
import { pathPos, Router } from '../path/router';
import { Building, buildingsFromPayload } from '../world/buildings';
import type { Gazetteer } from '../world/gazetteer';
import { InterCityGraph } from '../world/interCity';
import { emptyStats, type Region } from '../world/region';
import { RegionManager, type View } from '../world/regionManager';
import { MODE, RoadGraph } from '../world/roadGraph';
import { GridIndex } from '../world/spatialIndex';
import { Clock, DAY, YEAR_DAYS } from './clock';
import { BINS, familiesFromCohort, placeFamilies } from './families';
import { Household } from './household';
import { ensureAssignments, lifeCheck, movingUnit } from './lifecycle';
import { debugMenu, debugRun } from './debug';
import { News, NEWS } from './news';
import { arriveHousehold, beginMigration, checkTransit, relocate, transitPos, whyText, WHY } from './migration';
import { familyName, firstName, namesAt, pickPool, surnameFor, type NameMix } from './names';
import { Person, stageFor } from './person';
import { ALIVE, EV, FLAG, Registry, UNKNOWN } from './registry';
import { Rng } from './rng';
import { goalFor } from './schedule';
import { classifyAs } from '../data/tags';
import { money, startTally, summarize, type Tally } from './summary';
import { dynasties, newEconHistory, societyYear, type EconHistory } from './society';
import { addUnits, homeValue, newMarket, PHASE_NAMES, sharesValue, type Market } from './market';
import { businessesIn, type Business } from './business';
import { AREA_NAMES, govKey, type Gov } from './gov';
import { rollTraits, traitList, TRAIT } from './traits';
import { friendsOf, MET_TEXT } from './social';
import { HEALTH } from './health';
import { rulesText } from './rules';
import type { BizInfo, PersonLife } from '../shared/messages';
import { budgetOf, canAfford, econOf, type EconStats, econStats, EDU, EDU_NAMES, estimateIncome, householdCash, initPerson, JOBS, jobTitle, netWorth, sectorNeed, sellHome, TENURE, townEconomy, townRent, working } from './economy';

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
  mother?: number;
  father?: number;
  flags?: number;
}

interface RoleIndex {
  home: GridIndex;
  work: GridIndex;
  school: GridIndex;
  leisure: GridIndex;
  /** Universities with seats. */
  college: GridIndex;
}

/** Where a building is and what it's called, kept while its town isn't loaded but people use it. */
interface Ghost {
  x: number;
  y: number;
  r: number;
  label: string;
}

/** A line of the world chronicle: text with person ids woven in. */
export interface ChronEntry {
  day: number;
  parts: (string | number)[];
  fav: boolean;
  /** A world milestone (firsts, generations, countries, records): kept forever. */
  big?: boolean;
}

const SAVE_FORMAT = 'world-sim';
const STAGE_IDX: Record<string, number> = { INFANT: 0, CHILD: 1, STUDENT: 2, ADULT: 3, RETIRED: 4 };

/** A name without accents, case or the letters ASCII spells otherwise (ð → d, þ → th, æ → ae, ø → o). */
const FOLD: Record<string, string> = { ð: 'd', đ: 'd', þ: 'th', æ: 'ae', ø: 'o', œ: 'oe', ß: 'ss', ł: 'l', ı: 'i', ħ: 'h' };
function foldName(x: string): string {
  return x
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ðđþæøœßłıħ]/g, (c) => FOLD[c]);
}

interface GroupFilter {
  /** Needs the registry (includes the dead). */
  registry: boolean;
  /** true: living only; false: dead only; null: both. */
  alive: boolean | null;
  set: Set<number> | null;
  name: string;
  ci: number;
  first: Region | undefined;
  pred: ((id: number, p: Person | undefined) => boolean) | null;
}
/** World population milestones after `after`: 1,000, 2,500, 5,000, 10,000, 25,000, ... */
const nextPopMilestone = (after: number) => {
  let m = 1000;
  while (m <= after) m *= String(m)[0] === '1' ? 2.5 : 2;
  return m;
};
const TOWN_MILESTONES = [100, 1000, 10000, 100000, 1e6];

const STATE_TEXT: Record<string, string> = {
  AT_HOME: 'At home', COMMUTING: 'On the way', AT_WORK: 'At work', AT_SCHOOL: 'At school',
  AT_LEISURE: 'Out', SLEEPING: 'Asleep', MIGRATING: 'Moving', DEAD: 'Dead',
};

const fmtTime = (minute: number) => {
  const m = ((minute % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** "a nurse", "an engineer". */
/** "2 years, 3 months and 1 day". */
export function spanLabel(s: { years: number; months: number; weeks: number; days: number; hours: number }): string {
  const parts = (
    [[s.years, 'year'], [s.months, 'month'], [s.weeks, 'week'], [s.days, 'day'], [s.hours, 'hour']] as [number, string][]
  ).filter(([v]) => v > 0).map(([v, u]) => `${v.toLocaleString('en-US')} ${u}${v === 1 ? '' : 's'}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}

export function article(title: string) {
  const t = title.toLowerCase();
  return `${/^[aeiou]/.test(t) ? 'an' : 'a'} ${t}`;
}

/** "grandchild", "great-grandchild", "great-great-grandchild"... for n generations down. */
function descWord(n: number) {
  if (n <= 1) return 'child';
  if (n === 2) return 'grandchild';
  return 'great-'.repeat(n - 2) + 'grandchild';
}

export class Sim {
  rng: Rng;
  clock = new Clock(CONFIG.startYear);
  /** Everyone who ever lived. */
  reg = new Registry();
  news = new News(this);
  /** The world's cities (loaded by the worker shortly after start). */
  gaz: Gazetteer | null = null;
  persons = new Map<number, Person>();
  alive: Person[] = [];
  /** The living who are on the loaded map (or driving to a new town): the ones who move. */
  awake: Person[] = [];
  households = new Map<number, Household>();
  buildings = new Map<number, Building>();
  ghosts = new Map<number, Ghost>();
  regions: RegionManager;
  router = new Router();
  interCity = new InterCityGraph();
  private roleIdx: RoleIndex | null = null;
  nextHouseholdId = 1;
  followId: number | null = null;
  favs = new Set<number>();
  flows = new Map<string, Flow>();
  yearBirths = 0;
  yearDeaths = 0;
  lastYearBirths = 0;
  lastYearDeaths = 0;
  totalBirths = 0;
  totalDeaths = 0;
  babyBoys = new Map<string, number>();
  babyGirls = new Map<string, number>();
  lastBabyBoys: [string, number][] = [];
  lastBabyGirls: [string, number][] = [];
  /** Ages at death, most recent last (a window, for life expectancy). */
  private deathAgeRing = new Uint8Array(20000);
  private deathAgeN = 0;
  worldHistory: { year: number; pop: number }[] = [];
  chronicle: ChronEntry[] = [];
  /** One-off chronicle events already told (first birth, first in a country, ...). */
  private firsts = new Set<string>();
  records = {
    oldestEver: null as null | { id: number; age: number },
    farthest: null as null | { id: number; km: number; from: string; to: string },
  };
  maxGen = 1;
  popMilestone = 0;
  /** Unpartnered adults by region, for pairing (rebuilt by the census). */
  private singles = new Map<number, Person[]>();
  singlesStale = true;
  /** Households on a trip off the map (long moves, moves while skipping or out of view). */
  transit: Household[] = [];
  /** Totals from the last census. */
  cen = { n: 0, stages: [0, 0, 0, 0, 0], ageSum: 0, adults: 0, employed: 0, migrating: 0, countries: 0, towns: 0, at: 0 };
  /** Lower-cased names for search, by string id (rebuilt if the registry's strings change). */
  private lowNames: string[] = [];
  private lowFor: string[] | null = null;
  lagging = false;
  private lastDay = 0;
  private graphDirty = false;
  private indexDirty = false;
  seed: number;
  /** False until a world is created or loaded: no regions load, nothing runs. */
  started = false;
  /** Day the world began (for "years simulated"). */
  startDay = 0;
  /** Sim seconds of a year skip still to run, and its size. */
  skipLeft = 0;
  skipTotal = 0;
  /** What the running skip covers ("2 years and 3 months"). */
  skipLabel = '';
  /** The skip's report is up: the clock waits until it's closed. */
  held = false;
  /**
   * The camera jumped somewhere (real ms when it did, 0 = no): the clock waits until everything
   * there has loaded, so nothing happens on a blank map.
   */
  loadHold = 0;
  /** Counts what happens during a year skip, for the summary at the end. */
  tally: Tally | null = null;
  /** The world economy, businesses, town governments, yearly figures, life expectancy by income. */
  market: Market = newMarket();
  businesses = new Map<number, Business>();
  nextBizId = 1;
  /** Businesses by town cell and sector; by building. */
  bizIndex = new Map<number, Business[]>();
  bizByBuilding = new Map<number, number>();
  govs = new Map<string, Gov>();
  econHistory: EconHistory = newEconHistory();
  lifeByIncome = new Float64Array(10);
  /** Everyone 14 and over by region (rebuilt with the list of singles): for friends, owners, victims, candidates. */
  private locals = new Map<number, Person[]>();
  localsIn(regionId: number): Person[] | undefined {
    return this.locals.get(regionId);
  }

  constructor(public post: Post, seed = CONFIG.seed) {
    this.seed = seed;
    this.rng = new Rng(seed);
    this.regions = new RegionManager(this);
    this.router.majorRoads = () => this.interCity;
    this.hookNews();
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

  setGazetteer(g: Gazetteer) {
    this.gaz = g;
    for (const r of this.regions.all()) r.town = undefined;
  }

  // =====================================================================
  // People, households, assignments
  // =====================================================================

  createPerson(s: CreateSpec): Person {
    const hh = s.household;
    const regionId = hh.regionId ?? s.regionId;
    const id = this.reg.add({ sex: s.sex, birthDay: s.birthDay, first: s.first, last: s.last, mother: s.mother, father: s.father, flags: s.flags, bornIn: regionId });
    const p = new Person(id, s.sex, s.birthDay);
    p.first = s.first;
    p.last = s.last;
    p.lifeStage = stageFor(p.ageYears(this.clock.day));
    p.regionId = regionId;
    p.at = s.at;
    p.x = s.pos[0];
    p.y = s.pos[1];
    hh.members.add(id);
    p.householdId = hh.id;
    p.homeId = hh.homeId;
    p.housed = hh.regionId != null;
    p.slot = this.alive.length;
    this.alive.push(p);
    this.persons.set(id, p);
    const r = this.regions.get(regionId);
    if (r) r.everPopulated = true;
    if (s.flags && s.flags & FLAG.FAVORITE) this.favs.add(id);
    rollTraits(this, p, s.mother ? this.persons.get(s.mother) : undefined, s.father ? this.persons.get(s.father) : undefined);
    initPerson(this, p, p.ageYears(this.clock.day));
    this.refreshAwake(p);
    return p;
  }

  /** Take a person out of the simulation (on death; the registry keeps them). */
  removePerson(p: Person) {
    this.removeFromHousehold(p);
    this.setJob(p, null);
    this.setSchool(p, null);
    this.sleep(p);
    const last = this.alive.pop()!;
    if (last !== p) {
      this.alive[p.slot] = last;
      last.slot = p.slot;
    }
    p.slot = -1;
    this.persons.delete(p.id);
    if (this.followId === p.id) this.followId = null;
  }

  private regionDetail(id: number) {
    const r = this.regions.get(id);
    return !!r && r.detail;
  }

  /** Put a person on (or take them off) the moving map, according to where they are. */
  refreshAwake(p: Person) {
    const want = p.slot >= 0 && p.prisonUntil <= this.clock.day && (p.state === 'MIGRATING' ? p.path != null : this.regionDetail(p.regionId));
    if (want) {
      if (p.aslot < 0) {
        p.aslot = this.awake.length;
        this.awake.push(p);
      }
    } else this.sleep(p);
  }

  private sleep(p: Person) {
    if (p.aslot < 0) return;
    const last = this.awake.pop()!;
    if (last !== p) {
      this.awake[p.aslot] = last;
      last.aslot = p.aslot;
    }
    p.aslot = -1;
    p.routePending = false;
    p.away = false;
    if (p.path && p.state !== 'MIGRATING') this.arrive(p);
  }

  newHousehold(): Household {
    const h = new Household(this.nextHouseholdId++);
    h.lastBudget = this.clock.day;
    this.households.set(h.id, h);
    return h;
  }

  private removeFromHousehold(p: Person) {
    if (p.householdId == null) return;
    const hh = this.households.get(p.householdId);
    p.householdId = null;
    p.housed = false;
    if (!hh) return;
    hh.members.delete(p.id);
    if (hh.members.size === 0) {
      // The last one out sells the home (and keeps the proceeds).
      if (hh.tenure !== TENURE.RENT) {
        p.cash += hh.price * 0.97 - hh.mortgage;
        hh.tenure = TENURE.RENT;
        hh.price = hh.mortgage = 0;
      }
      if (hh.reservedHome != null) {
        const b = this.buildings.get(hh.reservedHome);
        if (b) b.reserved = Math.max(0, b.reserved - 1);
        this.touchFree(b);
        hh.reservedHome = null;
      }
      this.placeHousehold(hh, null, null);
      this.households.delete(hh.id);
    }
  }

  /**
   * Where a household lives: a town (null = homeless) and, if known, the building. In a town that
   * isn't loaded the building can stay unknown until it loads.
   */
  placeHousehold(hh: Household, regionId: number | null, homeId: number | null) {
    // Leaving a home they own (for another, another town, or the street): it's sold.
    if (hh.tenure !== TENURE.RENT && (regionId !== hh.regionId || regionId == null || (hh.homeId != null && homeId != null && homeId !== hh.homeId))) sellHome(this, hh);
    if (hh.homeId != null) {
      const b = this.buildings.get(hh.homeId);
      if (b) {
        b.households.delete(hh.id);
        this.touchFree(b);
      }
    }
    if (hh.regionId != null) {
      const r = this.regions.get(hh.regionId);
      if (r) r.occHomes--;
    }
    hh.homeId = homeId;
    hh.regionId = regionId;
    if (homeId != null) {
      const b = this.buildings.get(homeId);
      if (b) {
        b.households.add(hh.id);
        this.touchFree(b);
      }
    }
    if (regionId != null) this.regions.getOrCreate(regionId).occHomes++;
    for (const m of hh.members) {
      const p = this.persons.get(m);
      if (!p) continue;
      p.homeId = homeId;
      p.housed = regionId != null;
      if (regionId != null && p.regionId !== regionId) {
        p.regionId = regionId;
        this.refreshAwake(p);
      }
    }
  }

  /** Move a household into a loaded building (null = out on the street). */
  setHome(hh: Household, id: number | null) {
    if (id == null) return this.placeHousehold(hh, null, null);
    const b = this.buildings.get(id);
    this.placeHousehold(hh, b ? b.regionId : hh.regionId, id);
  }

  moveToHousehold(p: Person, hh: Household) {
    if (p.householdId === hh.id) return;
    this.removeFromHousehold(p);
    hh.members.add(p.id);
    p.householdId = hh.id;
    p.homeId = hh.homeId;
    p.housed = hh.regionId != null;
    if (hh.regionId != null) p.regionId = hh.regionId;
    p.homePressure = 0;
    this.refreshAwake(p);
  }

  /** A group of people sets up a new household in a vacant home. */
  moveUnitToHome(unit: Person[], homeId: number) {
    const hh = this.newHousehold();
    this.setHome(hh, homeId);
    for (const m of unit) this.moveToHousehold(m, hh);
  }

  /** A group sets up a new household in a town that isn't loaded (address assigned when it loads). */
  moveUnitToRegion(unit: Person[], regionId: number) {
    const hh = this.newHousehold();
    this.placeHousehold(hh, regionId, null);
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
    if (p.homeId != null) {
      const b = this.buildings.get(p.homeId);
      if (b) return b.pos;
      const g = this.ghosts.get(p.homeId);
      if (g) return [g.x, g.y];
    }
    return [p.x, p.y];
  }

  /** A spot in a region where people without an address yet are placed: around its town. */
  spotIn(r: Region): [number, number] {
    const b = r.bbox;
    const cx = r.placePop > 0 ? r.placeLng : (b[0] + b[2]) / 2, cy = r.placePop > 0 ? r.placeLat : (b[1] + b[3]) / 2;
    const x = Math.min(b[2] - 1e-6, Math.max(b[0], cx + this.rng.range(-0.006, 0.006)));
    const y = Math.min(b[3] - 1e-6, Math.max(b[1], cy + this.rng.range(-0.004, 0.004)));
    return [x, y];
  }

  // =====================================================================
  // Places: names, countries, cities
  // =====================================================================

  /**
   * The town a region belongs to: its own place, else the nearest city, else 'Countryside'. Names
   * that differ only by accents (Hafnarfjordur, Hafnarfjörður) are one town, shown in its own
   * spelling (the one with the most accents).
   */
  label(r: Region): string {
    if (r.town == null || r.townKey == null) {
      if (r.town == null) {
        let t = r.placeName;
        if (!t && this.gaz) {
          const i = this.gaz.nearest(r.placeLng, r.placeLat, 15);
          if (i >= 0) t = this.gaz.names[i];
        }
        if (!this.gaz && !t) return 'Countryside';
        r.town = t || 'Countryside';
      }
      const key = foldName(r.town);
      r.townKey = key;
      const had = this.spelling.get(key);
      const marks = (x: string) => x.normalize('NFD').length - x.length + (/[^\x00-\x7f]/.test(x) ? 1 : 0);
      if (had == null || marks(r.town) > marks(had)) this.spelling.set(key, r.town);
    }
    return this.spelling.get(r.townKey)!;
  }
  private spelling = new Map<string, string>();

  countryOf(r: Region): number {
    if (r.country == null) {
      if (!this.gaz) return -1;
      r.country = this.gaz.countryAt(r.placeLng, r.placeLat);
    }
    return r.country;
  }

  countryName(r: Region): string {
    return this.gaz ? this.gaz.countryName(this.countryOf(r)) : '';
  }

  /**
   * The state (province, ...) of the town a region belongs to ('' if unknown): where its own place
   * is, or, for countryside named after the nearest city, where that city is (fields across the
   * river from a town are still that town's).
   */
  stateName(r: Region): string {
    if (r.admin == null) {
      if (!this.gaz) return '';
      let x = r.placeLng, y = r.placeLat;
      if (!r.placeName) {
        // The city it's named after (the nearest of that name), else the nearest one.
        const name = this.label(r);
        let i = -1, best = 40;
        this.gaz.within(r.placeLng, r.placeLat, 40, (j, km) => {
          if (km < best && this.gaz!.names[j] === name) {
            best = km;
            i = j;
          }
        });
        if (i < 0) i = this.gaz.nearest(r.placeLng, r.placeLat, 15);
        if (i >= 0) {
          x = this.gaz.lng[i];
          y = this.gaz.lat[i];
        }
      }
      r.admin = this.gaz.stateAt(x, y);
    }
    return r.admin;
  }

  /**
   * An area nobody living in it may leave (set from a town's debug menu): a town, a state or a
   * country. People elsewhere move as usual (and may move in).
   */
  limit: { kind: 'town' | 'state' | 'country'; country: number; state: string; town: string; label: string } | null = null;
  /** A move the player asked for (debug) ignores the limit. */
  forceMove = false;

  /** Whether a region is inside the limit (everywhere is, with none). */
  inLimit(r: Region): boolean {
    const L = this.limit;
    if (!L) return true;
    if (this.countryOf(r) !== L.country) return false;
    if (L.kind === 'country') return true;
    if (this.stateName(r) !== L.state) return false;
    return L.kind === 'state' || this.townKey(r) === L.town;
  }

  /** Whether someone living in `fromId` may move to `to`. */
  moveOk(fromId: number, to: Region): boolean {
    if (!this.limit || this.forceMove) return true;
    const f = this.regions.get(fromId);
    return !f || !this.inLimit(f) || this.inLimit(to);
  }

  /** Whether someone in `from` is held by the limit. */
  confined(from: Region): boolean {
    return !!this.limit && !this.forceMove && this.inLimit(from);
  }

  /** A quick test of a gazetteer city against the limit, before making its region. */
  cityInLimit(i: number): boolean {
    const L = this.limit, g = this.gaz;
    if (!L || !g) return true;
    if (g.country[i] !== L.country) return false;
    if (L.kind === 'country') return true;
    const st = g.state[i] === 0xffff ? '' : g.stateNames[g.state[i]] ?? '';
    if (st && st !== L.state) return false;
    return L.kind === 'state' || foldName(g.names[i]) === foldName(L.label);
  }

  /** "Iowa, United States". */
  area(r: Region): string {
    const s = this.stateName(r), c = this.countryName(r);
    return s && c ? `${s}, ${c}` : s || c;
  }

  /** One town: its name in one state of one country (there are Wiltons in Iowa and Connecticut). */
  townKey(r: Region): string {
    return `${this.label(r)}\u0000${this.countryOf(r)}\u0000${this.stateName(r)}`;
  }

  /** "Wilton, Iowa, United States". */
  where(regionId: number): string {
    const r = this.regions.get(regionId);
    if (!r) return '';
    const a = this.area(r);
    return a ? `${this.label(r)}, ${a}` : this.label(r);
  }

  /** The region a mover settles in when heading for gazetteer city i (estimated if never seen). */
  cityRegion(i: number): Region {
    return this.regions.cityRegion(this.gaz!, i, this.rng);
  }

  // =====================================================================
  // Spatial queries
  // =====================================================================

  /** The local name pools of a region (by its own location, so names fit the place). */
  nameMix(r: Region): NameMix {
    return (r.names ??= namesAt(...r.center));
  }

  /** A free home near pos (in regionId, if given; one someone living in `from` may move to). */
  findHome(pos: [number, number], radius: number, regionId?: number, from?: number): Building | null {
    if (!this.roleIdx) return null;
    let room = false;
    for (const r of this.regions.active()) if (r.detail && r.homeCap - r.occHomes > 0 && (regionId == null || r.id === regionId)) room = true;
    if (!room) return null;
    const fr = from != null ? this.regions.get(from) : undefined;
    const held = !!fr && this.confined(fr);
    const ids = this.roleIdx.home.kNearest(pos[0], pos[1], radius, 6, (id) => {
      const b = this.buildings.get(id);
      if (!b || b.homesFree <= 0 || (regionId != null && b.regionId !== regionId)) return false;
      const r = held ? this.regions.get(b.regionId) : undefined;
      return !held || !r || this.inLimit(r);
    });
    return ids.length ? this.buildings.get(ids[this.rng.int(ids.length)])! : null;
  }

  findJob(lng: number, lat: number): Building | null {
    if (!this.roleIdx) return null;
    let room = false;
    for (const r of this.regions.active()) if (r.detail && r.jobCap - r.occJobs > 0) room = true;
    if (!room) return null;
    const ids = this.roleIdx.work.kNearest(lng, lat, CONFIG.life.jobRadius, 14, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.jobsFree > 0;
    });
    if (!ids.length) return null;
    // Among the nearby openings, the trades the town is short of pull hardest.
    const r = this.regions.at(lng, lat);
    let total = 0;
    const w = ids.map((id) => {
      const v = sectorNeed(r, this.buildings.get(id)!.sector) ** 2;
      total += v;
      return v;
    });
    let u = this.rng.next() * total;
    for (let i = 0; i < ids.length; i++) if ((u -= w[i]) <= 0) return this.buildings.get(ids[i])!;
    return this.buildings.get(ids[ids.length - 1])!;
  }

  findSchool(lng: number, lat: number): Building | null {
    if (!this.roleIdx) return null;
    // Building ids can be negative (Overture footprints), so no -1 "not found" sentinel here.
    const [id] = this.roleIdx.school.kNearest(lng, lat, CONFIG.life.schoolRadius, 1, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.seatsFree > 0;
    });
    return id != null ? this.buildings.get(id)! : null;
  }

  /** The nearest university with a free seat within 40 km. */
  findCollege(lng: number, lat: number): Building | null {
    if (!this.roleIdx) return null;
    const [id] = this.roleIdx.college.kNearest(lng, lat, 40000, 1, (id) => {
      const b = this.buildings.get(id);
      return !!b && b.collegeCap - b.students.size > 0;
    });
    return id != null ? this.buildings.get(id)! : null;
  }

  /**
   * Where someone goes to college: a university on the map near home; else their own town if it's
   * big enough to have one (about 40,000 people) or a city within 50 km; else (young and free to
   * go) a move to a city with one.
   */
  private collegeNear = new Map<number, number>();
  private collegeFar = new Map<number, number>();
  collegeFor(p: Person): { label: string; building?: number; moveTo?: Region } {
    const pos = this.homePos(p);
    if (p.aslot >= 0) {
      const u = this.findCollege(pos[0], pos[1]);
      if (u) return { label: u.name ?? `University in ${this.label(this.regions.get(u.regionId)!)}`, building: u.id };
    }
    const r = this.regions.get(p.regionId);
    const g = this.gaz;
    if (r && r.placePop >= 40000) return { label: `University of ${this.label(r)}` };
    // A big city within 50 km (the same for a whole town, kept).
    let near = this.collegeNear.get(r ? r.id : -1);
    if (near == null) {
      near = -1;
      if (g) {
        g.within(pos[0], pos[1], 50, (i) => {
          if (g.pop[i] >= 100000 && (near! < 0 || g.pop[i] > g.pop[near!])) near = i;
        });
      }
      if (r) this.collegeNear.set(r.id, near);
    }
    if (near >= 0) return { label: `University of ${g!.names[near]}` };
    // None: someone young and free goes to the city most worth moving to (kept per square degree).
    const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
    let free = p.partnerId == null && p.state !== 'MIGRATING';
    if (free && hh) for (const id of hh.members) if (id !== p.id && !this.reg.isParentOf(id, p.id) && this.reg.mother[id] !== this.reg.mother[p.id]) free = false;
    if (free && g) {
      const key = Math.floor(pos[0] + 180) * 1000 + Math.floor(pos[1] + 90);
      let best = this.collegeFar.get(key);
      if (best == null) {
        best = -1;
        let bestW = 0;
        g.within(pos[0], pos[1], 600, (i, km) => {
          if (g.pop[i] < 100000) return;
          const w = g.pop[i] / (20 + km) ** 2;
          if (w > bestW) {
            bestW = w;
            best = i;
          }
        });
        this.collegeFar.set(key, best);
      }
      if (best >= 0) {
        const to = this.cityRegion(best);
        // Held in by the limit: they study from home.
        if (this.moveOk(p.regionId, to)) return { label: `University of ${g.names[best]}`, moveTo: to };
      }
    }
    return { label: r ? `College in ${this.label(r)}` : 'College' };
  }

  /** A student leaves home for a college town. */
  moveForCollege(p: Person, to: Region) {
    beginMigration(this, [p], to, undefined, 0, WHY.STUDY);
  }

  /** "Nurse" + "\u0001" + where: a job, as stored in someone's story. */
  jobLabel(p: Person, where: string): string {
    const t = jobTitle(p.occ);
    return t ? `${t}\u0001${where}` : where;
  }

  /** "Started as a nurse at Landspítali", from a stored job. */
  jobText(stored: string, verb = 'Started'): string {
    const [title, where] = stored.includes('\u0001') ? stored.split('\u0001') : ['', stored];
    const place = where.startsWith('work in ') ? `in ${where.slice(8)}` : `at ${where}`;
    return title ? `${verb} as ${article(title)} ${place}` : `${verb} work ${place}`;
  }

  /** Can't pay the rent: out on the street. An owned home is sold at a loss. */
  evict(hh: Household) {
    const rid = hh.regionId;
    if (rid == null) return;
    sellHome(this, hh, true);
    hh.arrears = 0;
    const r = this.regions.get(rid);
    for (const id of hh.members) {
      const p = this.persons.get(id);
      if (!p) continue;
      if (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') this.reg.event(id, this.clock.day, EV.EVICTED, rid);
      if (this.isFav(id)) this.chron([id, ` lost their home${r ? ` in ${this.label(r)}` : ''}`], true);
    }
    if (this.tally) this.tally.evictions++;
    // Family in town takes them in, if there's any with room; else they're on the street.
    const host = this.relativeHome(hh, rid);
    if (host) {
      for (const id of [...hh.members]) {
        const p = this.persons.get(id);
        if (p) this.moveToHousehold(p, host);
      }
      return;
    }
    this.placeHousehold(hh, null, null);
  }

  /** A parent's, grown child's or sibling's home in the town, with room for a household more. */
  private relativeHome(hh: Household, rid: number): Household | undefined {
    const reg = this.reg;
    for (const id of hh.members) {
      const p = this.persons.get(id);
      if (!p || (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED')) continue;
      const rel = [reg.mother[id], reg.father[id], ...reg.kids(id)];
      for (const pa of [reg.mother[id], reg.father[id]]) if (pa) for (const s of reg.kids(pa)) if (s !== id) rel.push(s);
      for (const r of rel) {
        const q = r ? this.persons.get(r) : undefined;
        if (!q || q.householdId == null || q.householdId === hh.id || !q.housed || q.regionId !== rid || q.state === 'MIGRATING') continue;
        const h = this.households.get(q.householdId);
        if (h && !h.migrating && h.members.size + hh.members.size <= 8) return h;
      }
    }
    return undefined;
  }

  onGraduated(p: Person) {
    if (this.isFav(p.id) && p.edu >= EDU.BACHELOR) this.chron([p.id, ` earned a ${EDU_NAMES[p.edu].toLowerCase()}`], true);
  }

  leisureNear(homeId: number): number[] {
    const b = this.buildings.get(homeId);
    if (!b || !this.roleIdx) return [];
    if (!b.leisureNear) b.leisureNear = this.roleIdx.leisure.kNearest(b.cx, b.cy, CONFIG.life.leisureRadius, 8);
    return b.leisureNear;
  }

  /** Unpartnered adults in a region and its eight neighbours. */
  singlesNear(regionId: number): Person[][] {
    const g = this.regions.grid;
    const [ix, iy] = g.cellOf(regionId);
    const out: Person[][] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const l = this.singles.get(g.idAt(ix + dx, iy + dy));
        if (l && l.length) out.push(l);
      }
    return out;
  }

  // =====================================================================
  // Regions: activation, deactivation, inter-city tiles
  // =====================================================================

  /** Rebuild the stitched street graph and indexes from every ACTIVE region with detail. */
  private rebuildWorld() {
    this.graphDirty = false;
    const roads = this.regions.active().filter((r) => r.detail && r.roads).map((r) => r.roads!);
    const old = this.router.graph;
    const g = RoadGraph.build(roads, CONFIG.walkSpeed);
    this.router.setGraph(g);
    for (const b of this.buildings.values()) {
      // The street corner a building already had, if it's still on the network (looking it up
      // again for every building is most of a rebuild once many towns are loaded).
      let k = -1;
      if (old && b.node >= 0 && b.node < old.nodeCount) {
        const j = g.index.get(old.osmIds[b.node]);
        if (j !== undefined && g.isMain(j)) k = j;
      }
      // Out to 3 km: a farm far down its lane still walks to the road rather than not going at all.
      b.node = k >= 0 ? k : g.nearestNode(b.cx, b.cy, 3000);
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
      college: new GridIndex(0.02, lat0),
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
      (b.has(ROLE.HOME) && b.homesFree > 0 ? 1 : 0) | (b.has(ROLE.WORK) && b.jobsFree > 0 ? 2 : 0) | (b.has(ROLE.SCHOOL) && b.seatsFree > 0 ? 4 : 0) |
      (b.collegeCap > b.students.size ? 8 : 0);
    const diff = want ^ b.freeFlags;
    if (!diff) return;
    const grids: [number, GridIndex][] = [[1, idx.home], [2, idx.work], [4, idx.school], [8, idx.college]];
    for (const [f, g] of grids) {
      if (!(diff & f)) continue;
      if (want & f) g.insert(b.id, b.cx, b.cy);
      else g.remove(b.id, b.cx, b.cy);
    }
    b.freeFlags = want;
  }

  /**
   * A town's streets and buildings arrived: its residents take up their homes again (or are given
   * one, if they moved here while it wasn't loaded), commuters reclaim their jobs and seats, and
   * everyone appears where their routine has them right now.
   */
  onRegionData(payload: RegionSimPayload) {
    this.onRegionsData([payload]);
  }

  /** Downloads that arrived since the last step. */
  private arrivals: RegionSimPayload[] = [];
  private nextIntake = 0;

  /**
   * Towns' streets and buildings arrived (all that came since the last step, in one go): their
   * residents take up their homes again (or are given one, if they moved there while it wasn't
   * loaded), commuters reclaim their jobs and seats, and everyone appears where their routine has
   * them right now.
   */
  onRegionsData(payloads: RegionSimPayload[]) {
    if (!this.started) {
      // Downloads that finished after the world was cleared.
      for (const p of payloads) this.post({ type: 'regionDeactivated', id: p.regionId });
      return;
    }
    const fresh: Region[] = [];
    for (const payload of payloads) {
      const r = this.regions.getOrCreate(payload.regionId);
      r.loading = false;
      const stale = !r.pinned && performance.now() - r.lastWanted > CONFIG.demoteGraceSec * 1000 + 2000;
      if (stale || r.detail) {
        if (!r.detail) this.post({ type: 'regionDeactivated', id: r.id });
        continue;
      }
      const list = buildingsFromPayload(r.id, payload.buildings);
      r.buildingIds = [];
      let homeCap = 0, jobCap = 0, schoolCap = 0;
      for (const b of list) {
        if (this.buildings.has(b.id)) continue;
        this.buildings.set(b.id, b);
        this.ghosts.delete(b.id);
        r.buildingIds.push(b.id);
        homeCap += b.homeCap;
        jobCap += b.jobCap;
        schoolCap += b.schoolCap;
      }
      r.bCount = Math.max(1, list.length);
      r.roads = payload.roads;
      // Homes built here since the world began: new flats in its residential buildings.
      if (r.built > 0) addUnits(this, r, r.built, r.id);
      r.homeCap = homeCap + r.built;
      r.jobCap = jobCap;
      r.schoolCap = schoolCap;
      r.capKnown = true;
      r.occJobs = 0;
      r.state = 'ACTIVE';
      r.detail = true;
      this.regions.touchCapacity(r);
      fresh.push(r);
    }
    if (!fresh.length) return;
    this.regions.activeChanged();
    this.graphDirty = false;
    this.rebuildWorld();

    const ids = new Map<number, Region>();
    for (const r of fresh) ids.set(r.id, r);
    const mine = new Map<number, Region>();
    for (const r of fresh) for (const id of r.buildingIds) mine.set(id, r);
    // Households living there take their own homes back; newcomers get the free ones.
    const pending = new Map<Region, Household[]>();
    for (const hh of this.households.values()) {
      if (hh.reservedHome != null && mine.has(hh.reservedHome)) this.buildings.get(hh.reservedHome)!.reserved++;
      const r = hh.regionId != null ? ids.get(hh.regionId) : undefined;
      if (!r || hh.migrating) continue;
      const b = hh.homeId != null ? this.buildings.get(hh.homeId) : undefined;
      if (b && b.regionId === r.id && b.has(ROLE.HOME) && b.homeCap - b.households.size > 0) {
        b.households.add(hh.id);
        this.touchFree(b);
      } else {
        let l = pending.get(r);
        if (!l) pending.set(r, (l = []));
        l.push(hh);
      }
    }
    for (const [r, list] of pending) {
      const vacant = r.buildingIds.map((id) => this.buildings.get(id)!).filter((b) => b.has(ROLE.HOME) && b.homesFree > 0);
      const rng = Rng.fromHash(this.seed, r.id, this.clock.day);
      rng.shuffle(vacant);
      let vi = 0;
      for (const hh of list) {
        while (vi < vacant.length && vacant[vi].homesFree <= 0) vi++;
        const b = vacant[vi];
        if (b) {
          hh.homeId = null;
          this.placeHousehold(hh, r.id, b.id);
        } else {
          // No room left: out on the street here, and soon off to find somewhere.
          this.placeHousehold(hh, null, null);
        }
      }
    }
    // Jobs and seats in these towns' buildings, wherever their holders live.
    const woken: Person[] = [];
    const count = new Map<number, number>();
    for (const p of this.alive) {
      if (p.workId != null) {
        const r = mine.get(p.workId);
        if (r) {
          const b = this.buildings.get(p.workId)!;
          if (b.workers.size < b.jobCap) {
            b.workers.add(p.id);
            r.occJobs++;
            this.touchFree(b);
          } else p.workId = null;
        }
      }
      if (p.schoolId != null && mine.has(p.schoolId)) {
        const b = this.buildings.get(p.schoolId)!;
        if (b.students.size < (b.schoolCap || b.collegeCap)) {
          b.students.add(p.id);
          this.touchFree(b);
        } else p.schoolId = null;
      }
      if (p.regionId != null && ids.has(p.regionId) && p.state !== 'MIGRATING') {
        woken.push(p);
        count.set(p.regionId, (count.get(p.regionId) ?? 0) + 1);
      }
    }
    for (const p of woken) {
      const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
      p.homeId = hh ? hh.homeId : null;
      p.housed = !!hh && hh.regionId != null;
      this.refreshAwake(p);
    }
    for (const p of woken) if (p.aslot >= 0 && (p.workPending || p.schoolPending || p.workId == null || p.schoolId == null)) this.ensureAssignments(p);
    // They appear wherever their routine has them right now: at work, at school, at home.
    this.settle(woken);
    this.singlesStale = true;
    for (const r of fresh) {
      const n = count.get(r.id) ?? 0;
      if (n) r.everPopulated = true;
      this.post({ type: 'regionActivated', id: r.id, bbox: r.bbox, label: this.label(r), hydrated: n, buildings: r.buildingIds.length });
      const waiting = this.pendingSpawns.get(r.id);
      if (waiting) {
        this.pendingSpawns.delete(r.id);
        for (const m of waiting) this.spawn(m);
      }
    }
  }

  deactivateRegion(r: Region) {
    this.deactivateRegions([r]);
  }

  /**
   * Nobody is looking at these towns any more: their streets and buildings leave memory, and their
   * people live on dormant (the buildings they use are remembered by position and name).
   */
  deactivateRegions(list: Region[]) {
    if (!list.length) return;
    const ids = new Set<number>();
    const mine = new Set<number>();
    for (const r of list) {
      ids.add(r.id);
      for (const id of r.buildingIds) {
        mine.add(id);
        const b = this.buildings.get(id);
        if (b && (b.households.size || b.workers.size || b.students.size)) this.ghosts.set(id, { x: b.cx, y: b.cy, r: r.id, label: this.buildingLabel(id) });
      }
    }
    for (const p of [...this.awake]) {
      if (p.state === 'MIGRATING') continue;
      if (p.regionId != null && ids.has(p.regionId)) {
        // Wherever they are in the routine, they're there now.
        if (p.path) this.arrive(p);
        if (p.at != null) {
          const b = this.buildings.get(p.at);
          if (b) {
            p.x = b.cx;
            p.y = b.cy;
          }
        }
        p.routePending = false;
        continue;
      }
      if (p.leisureId != null && mine.has(p.leisureId)) p.leisureId = null;
      if (p.at != null && mine.has(p.at)) p.away = true;
    }
    for (const hh of this.households.values()) if (hh.reservedHome != null && mine.has(hh.reservedHome)) hh.reservedHome = null;
    for (const r of list) {
      for (const id of r.buildingIds) this.buildings.delete(id);
      r.buildingIds = [];
      r.roads = null;
      r.detail = false;
      r.loading = false;
      r.state = r.occHomes > 0 ? 'AGGREGATE' : 'UNLOADED';
      r.occJobs = 0;
    }
    this.regions.activeChanged();
    for (const p of [...this.awake]) if (p.regionId != null && ids.has(p.regionId) && p.state !== 'MIGRATING') this.refreshAwake(p);
    // The street network is rebuilt once for them all.
    this.rebuildWorld();
    for (const r of list) this.post({ type: 'regionDeactivated', id: r.id });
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
  private icBuiltAt = 0;
  tick(realMs: number) {
    if (!this.started) return;
    // Skipping years needs no roads between towns (moves are timed, not driven): while skipping,
    // new tiles are folded in now and then rather than as each arrives.
    if (this.interCity.dirty && (!this.isFast() || performance.now() - this.icBuiltAt > 15000)) {
      this.interCity.rebuild();
      this.icBuiltAt = performance.now();
    }
    // Towns that arrived, together: each intake rebuilds the street network, so with many coming in
    // (zoomed out) they're gathered for a moment rather than taken one by one.
    if (this.arrivals.length && performance.now() >= this.nextIntake) {
      const t0 = performance.now();
      this.onRegionsData(this.arrivals.splice(0));
      const took = performance.now() - t0;
      this.nextIntake = performance.now() + Math.min(3000, took * 3);
    }
    if (this.graphDirty) this.rebuildWorld();
    else if (this.indexDirty) this.rebuildIndex();
    if (this.skipLeft > 0) {
      const t0 = this.clock.t;
      this.advance(this.skipLeft, CONFIG.skipBudgetMs);
      this.skipLeft -= this.clock.t - t0;
      if (this.skipLeft <= 0) this.endSkip();
    } else if (!this.clock.paused && !this.held && !this.loadHold) this.advance((realMs / 1000) * this.clock.speed, 12);
    if (!this.isFast()) this.router.process(CONFIG.routeBudgetMs, (job, path) => this.onRoute(job.personId, job.target, path));
  }

  /** Jump ahead: life, births, deaths and migration run on day steps; travel is skipped. */
  beginSkip(simSeconds: number) {
    if (!(simSeconds > 0)) return;
    if (!this.isFast()) {
      // Today's life checks not yet run happen now, before the skip takes over.
      this.lifeTick(1);
      this.lifeDay = -1;
      this.tally = startTally(this);
      // Everyone in transit gets where they were going; migrations complete.
      this.skipLeft = simSeconds;
      this.router.filterQueue(() => false);
      for (const hh of [...this.households.values()]) if (hh.migrating && hh.arriveAt == null) arriveHousehold(this, hh);
      for (const p of this.awake) {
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
    // Back to normal speed afterwards, whatever it was before.
    this.setSpeed(CONFIG.speed.default);
    if (this.tally) {
      this.post({ ...summarize(this, this.tally), label: this.skipLabel });
      this.tally = null;
      // Time stands still while the report is up.
      this.held = true;
    }
    // Resume from wherever the routine says everyone is now.
    this.settle(this.awake);
  }

  /** Put people straight where their routine has them at this moment. */
  settle(people: Iterable<Person>) {
    const c = this.clock;
    for (const p of [...people]) {
      if (p.state === 'MIGRATING' || p.aslot < 0) continue;
      const goal = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
      const b = goal.b != null ? this.buildings.get(goal.b) : undefined;
      if (b) this.teleport(p, b, goal.state);
      else {
        p.state = goal.state;
        p.away = goal.b != null;
        if (p.away) p.at = goal.b;
      }
    }
  }

  /** The day whose life checks are under way (-1: none), and how far through them it is. */
  private lifeDay = -1;
  private lifeA = 0;
  private lifeD = 0;

  /**
   * The day's life checks, spread over waking hours (7 AM to 10 PM): `frac` of them done by now.
   * On the map, everyone once a month (a thirtieth each day); off it, every three months.
   */
  private lifeTick(frac: number) {
    const day = this.lifeDay;
    if (day < 0) return;
    const A = this.awake;
    const start = day % 30;
    const totalA = A.length > start ? Math.ceil((A.length - start) / 30) : 0;
    const tA = frac >= 1 ? totalA : Math.floor(frac * totalA);
    while (this.lifeA < tA) {
      const i = start + this.lifeA++ * 30;
      if (i < A.length) lifeCheck(this, A[i], 1);
    }
    const P = this.alive;
    const chunk = Math.ceil(P.length / 91);
    const s = (day % 91) * chunk;
    const n = Math.max(0, Math.min(P.length, s + chunk) - s);
    const tD = frac >= 1 ? n : Math.floor(frac * n);
    while (this.lifeD < tD) {
      const i = s + this.lifeD++;
      const p = P[i];
      if (p && p.aslot < 0) lifeCheck(this, p, 3);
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
        const tod = (c.t % DAY) / DAY;
        this.lifeTick(Math.max(0, Math.min(1, (tod - 7 / 24) / (15 / 24))));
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

  private minuteStep() {
    const c = this.clock;
    const minute = c.minuteOfDay, day = c.day, weekend = c.weekend, now = c.t;
    if (minute % 60 === 30) this.rehomeHomeless();
    if (minute % 5 === 0 && this.transit.length) checkTransit(this);
    const g = this.router.graph;
    const A = this.awake;
    for (let i = 0; i < A.length; i++) {
      const p = A[i];
      if (p.state === 'MIGRATING') {
        if (p.path && now >= p.departT + p.path.total && p.householdId != null) {
          const hh = this.households.get(p.householdId);
          if (hh?.migrating) {
            arriveHousehold(this, hh);
            if (A[i] !== p) i--;
          }
        }
        continue;
      }
      if (p.path) {
        if (now < p.departT + p.path.total) continue;
        this.arrive(p);
      }
      if (p.routePending) continue;
      if (p.away) {
        // Still on the road somewhere off the map.
        if (now < p.awayUntil) continue;
        // Where they've been is on the map now: there they are.
        const ab = p.at != null ? this.buildings.get(p.at) : undefined;
        if (ab) {
          p.away = false;
          p.x = ab.cx;
          p.y = ab.cy;
        }
      }
      const goal = goalFor(this, p, minute, day, weekend);
      if (goal.b == null || goal.b === p.at) {
        p.state = goal.state;
        continue;
      }
      const to = this.buildings.get(goal.b);
      if (!to) {
        // Their destination is in a town that isn't loaded: they drive off the map to it.
        this.leaveMap(p, goal.b, goal.state);
        continue;
      }
      if (p.away) {
        this.comeBack(p, to, goal.b, goal.state);
        continue;
      }
      const from = p.at != null ? this.buildings.get(p.at) : undefined;
      const src = from && from.node >= 0 ? from.node : g ? g.nearestNode(p.x, p.y, 3000) : -1;
      // Nobody is ever moved without travelling: with no way there, they stay where they are.
      if (src < 0 || to.node < 0) continue;
      const fromPos: [number, number] = from ? from.pos : [p.x, p.y];
      const far = fastDist(fromPos[0], fromPos[1], to.cx, to.cy) > 1200;
      const mode = p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED' ? (far ? MODE.DRIVE : MODE.WALK) : MODE.WALK;
      this.router.enqueue({ personId: p.id, from: fromPos, to: to.pos, srcNode: src, dstNode: to.node, mode, target: goal.b });
      p.routePending = true;
      p.pendingTarget = goal.b;
    }
  }

  /** Seconds to drive between two places off the map (roads wind: a third longer than the crow flies). */
  private offMapDrive(a: [number, number], b: [number, number]) {
    return (fastDist(a[0], a[1], b[0], b[1]) * 1.3) / 13;
  }

  /** Where someone off the map is (the building they're at, as last seen), or where they left from. */
  private offMapAt(p: Person): [number, number] {
    const g = p.at != null ? this.ghosts.get(p.at) : undefined;
    return g ? [g.x, g.y] : [p.x, p.y];
  }

  /**
   * Off to a building in a town that isn't loaded: along the streets to the major roads and along
   * them towards it, seen all the way to the edge of what's known; the rest of the trip is off the map.
   */
  private leaveMap(p: Person, target: number, state: Person['state']) {
    const there = this.ghosts.get(target);
    const g = this.router.graph, ic = this.interCity;
    if (!p.away && there && g) {
      const from = p.at != null ? this.buildings.get(p.at) : undefined;
      const src = from && from.node >= 0 ? from.node : g.nearestNode(p.x, p.y, 3000);
      const y = ic.nearestNode(there.x, there.y, 15000);
      const path = src >= 0 && y >= 0 ? this.router.toJunction(from ? from.pos : [p.x, p.y], src, y, MODE.DRIVE) : null;
      if (path) {
        p.path = path;
        p.departT = this.now;
        p.pathIdx = 0;
        p.pathTarget = target;
        p.at = null;
        p.state = 'COMMUTING';
        p.restT = this.offMapDrive([ic.lng[y], ic.lat[y]], [there.x, there.y]);
        return;
      }
    }
    // Already off the map, or no road out of here: the whole trip is off the map.
    const a = p.away ? this.offMapAt(p) : ([p.x, p.y] as [number, number]);
    p.awayUntil = this.now + (there ? this.offMapDrive(a, [there.x, there.y]) : 0);
    p.away = true;
    p.at = target;
    p.state = state;
  }

  /** Back onto the map from off it: along the major roads into town, and its streets to the door. */
  private comeBack(p: Person, to: Building, target: number, state: Person['state']) {
    const a = this.offMapAt(p);
    const x = this.interCity.nearestNode(a[0], a[1], 15000);
    const path = x >= 0 && to.node >= 0 ? this.router.fromJunction(x, to.node, to.pos, MODE.DRIVE) : null;
    if (path) {
      p.away = false;
      p.path = path;
      p.departT = this.now;
      p.pathIdx = 0;
      p.pathTarget = target;
      p.at = null;
      p.state = 'COMMUTING';
      return;
    }
    // No road in that we know: they get there off the map, and are seen when they do.
    p.at = target;
    p.awayUntil = this.now + this.offMapDrive(a, to.pos);
    p.state = state;
  }

  private arrive(p: Person) {
    const path = p.path!;
    p.path = null;
    const b = p.pathTarget != null ? this.buildings.get(p.pathTarget) : undefined;
    if (!b && p.pathTarget != null && p.state !== 'MIGRATING') {
      // At the edge of the map on the way to a town that isn't loaded: off the map from here.
      p.at = p.pathTarget;
      p.away = true;
      p.awayUntil = this.now + p.restT;
      p.restT = 0;
      p.x = path.pts[path.pts.length - 2];
      p.y = path.pts[path.pts.length - 1];
      return;
    }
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
    p.away = false;
  }

  private onRoute(personId: number, target: number, path: import('../path/router').Path | null) {
    const p = this.persons.get(personId);
    if (!p || !p.routePending || p.pendingTarget !== target || p.state === 'MIGRATING' || p.aslot < 0) return;
    p.routePending = false;
    const b = this.buildings.get(target);
    if (!b) return;
    // No way there: they stay put (and try again later) rather than appear there.
    if (!path) return;
    p.path = path;
    p.departT = this.clock.t;
    p.pathIdx = 0;
    p.pathTarget = target;
    p.at = null;
    p.state = 'COMMUTING';
  }

  /**
   * Homeless adults on the map (with their partner and children) take a free home nearby, or else
   * set off for a town with room. Runs every sim hour, and daily during a year skip.
   */
  private rehomeHomeless() {
    const seen = new Set<number>();
    const full = new Set<number>();
    const stranded = new Map<number, Person[][]>();
    for (const p of this.awake) {
      if (p.housed || p.state === 'MIGRATING' || seen.has(p.id)) continue;
      if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
      const unit = movingUnit(this, p);
      for (const m of unit) seen.add(m.id);
      // No money for a home: they stay on the street until they have some.
      if (!canAfford(this, unit, this.regions.get(p.regionId))) continue;
      if (!full.has(p.regionId)) {
        const home = this.findHome([p.x, p.y], CONFIG.life.homeRadius, undefined, p.regionId);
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
    const fast = this.isFast();
    if (!fast || day % 7 === 0) this.rehomeHomeless();
    if (this.transit.length) checkTransit(this);
    // Skipping years, the count (and the list of singles) is refreshed half-yearly, not every time
    // a town loads: going through a million people takes a while.
    if ((this.singlesStale && (!fast || !this.singles.size)) || day % (fast ? 365 : 90) === 0) this.census(true);
    // Towns' food, health care and jobs: monthly (yearly while skipping years).
    if (day % (fast ? 365 : 30) === 0) townEconomy(this);
    // Life checks: at normal speeds spread through the waking day (see lifeTick), so things happen
    // at real times; skipping years, all at once.
    if (!fast) {
      this.lifeTick(1);
      this.lifeDay = day;
      this.lifeA = this.lifeD = 0;
      if (day % YEAR_DAYS === 0) this.rollYear();
      return;
    }
    this.lifeDay = -1;
    // On the map: a life-cycle check each month. Dormant: every three months. Skipping years, every
    // six months on the map and yearly off it (each check covers its whole period, so the odds are
    // the same).
    const A = this.awake;
    const aDays = fast ? 182 : 30, aMonths = fast ? 6 : 1;
    for (let i = day % aDays; i < A.length; i += aDays) lifeCheck(this, A[i], aMonths);
    // Off the map, a run of neighbours in the list each day (people listed together sit together
    // in memory: far quicker than picking every 365th).
    const P = this.alive;
    const dDays = fast ? 365 : 91, dMonths = fast ? 12 : 3;
    const chunk = Math.ceil(P.length / dDays);
    const end = Math.min(P.length, ((day % dDays) + 1) * chunk);
    for (let i = (day % dDays) * chunk; i < end && i < P.length; i++) {
      const p = P[i];
      if (p.aslot < 0) lifeCheck(this, p, dMonths);
    }
    if (day % YEAR_DAYS === 0) this.rollYear();
  }

  /**
   * Count everyone: per region (residents, adults, employed), world totals, and (with `singles`)
   * the index of unpartnered adults used for pairing.
   */
  /** The day the last census ran. */
  private cenDay = -1;
  census(singles: boolean) {
    const today = this.clock.day;
    this.cenDay = today;
    for (const r of this.regions.all()) {
      r.residents = 0;
      r.adults = 0;
      r.employed = 0;
    }
    const S = singles ? new Map<number, Person[]>() : null;
    const Lo = singles ? new Map<number, Person[]>() : null;
    let loId = NaN, loL: Person[] | undefined;
    const st = [0, 0, 0, 0, 0];
    let ageSum = 0, adults = 0, employed = 0, migrating = 0;
    let lastId = NaN, lastR: Region | undefined;
    for (const p of this.alive) {
      const age = Math.floor((today - p.birthDay) / YEAR_DAYS);
      ageSum += age;
      const si = STAGE_IDX[p.lifeStage];
      st[si]++;
      const isAdult = si === 3;
      const works = p.workId != null || p.workPending;
      if (isAdult) {
        adults++;
        if (works) employed++;
      }
      if (p.state === 'MIGRATING') {
        migrating++;
        continue;
      }
      if (p.regionId !== lastId) {
        lastId = p.regionId;
        lastR = this.regions.get(lastId);
      }
      if (lastR) {
        lastR.residents++;
        if (isAdult) {
          lastR.adults++;
          if (works) lastR.employed++;
        }
      }
      if (S && isAdult && p.partnerId == null && age <= 55) {
        let l = S.get(p.regionId);
        if (!l) S.set(p.regionId, (l = []));
        l.push(p);
      }
      if (Lo && age >= 14) {
        if (p.regionId !== loId) {
          loId = p.regionId;
          loL = Lo.get(loId);
          if (!loL) Lo.set(loId, (loL = []));
        }
        loL!.push(p);
      }
    }
    if (S) {
      this.singles = S;
      this.singlesStale = false;
    }
    if (Lo) this.locals = Lo;
    const countries = new Set<number>(), towns = new Set<string>();
    for (const r of this.regions.all()) {
      if (r.residents <= 0) continue;
      const ci = this.countryOf(r);
      countries.add(ci);
      towns.add(this.townKey(r));
    }
    this.cen = { n: this.alive.length, stages: st, ageSum, adults, employed, migrating, countries: countries.size, towns: towns.size, at: performance.now() };
    this.milestones();
  }

  /** World and town population milestones for the chronicle. */
  private milestones() {
    const n = this.alive.length;
    for (let m = nextPopMilestone(this.popMilestone); n >= m; m = nextPopMilestone(m)) {
      this.chron([`The world reaches ${m.toLocaleString('en-US')} people`], false, true);
      this.popMilestone = m;
    }
    for (const r of this.regions.all()) {
      if (r.residents < TOWN_MILESTONES[0] || r.residents < r.milestone) continue;
      let m = 0;
      for (const t of TOWN_MILESTONES) if (r.residents >= t) m = t;
      if (m > r.milestone) {
        r.milestone = m;
        if (r.placeName) this.chron([`${r.placeName} reaches ${m.toLocaleString('en-US')} residents`], false, m >= 1000);
      }
    }
  }

  private rollYear() {
    if (this.cenDay !== this.clock.day) this.census(false);
    let world = 0;
    for (const r of this.regions.all()) {
      const pop = r.residents;
      world += pop;
      r.lastYear = r.stats;
      r.stats = emptyStats();
      if (r.everPopulated) {
        r.popHistory.push(pop);
      }
      r.popLastYear = pop;
    }
    world += this.cen.migrating;
    for (const [k, f] of this.flows) {
      f.last = f.count;
      f.count = 0;
      if (!f.last) this.flows.delete(k);
    }
    this.lastYearBirths = this.yearBirths;
    this.lastYearDeaths = this.yearDeaths;
    this.yearBirths = 0;
    this.yearDeaths = 0;
    const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 10);
    this.lastBabyBoys = top(this.babyBoys);
    this.lastBabyGirls = top(this.babyGirls);
    this.babyBoys.clear();
    this.babyGirls.clear();
    this.worldHistory.push({ year: this.clock.simYear - 1, pop: world });
    // Very long histories keep their whole span, the distant past at a coarser grain.
    if (this.worldHistory.length > 4000) this.worldHistory = this.worldHistory.filter((_, i) => i >= 2000 || i % 2 === 0);
    societyYear(this);
  }

  // =====================================================================
  // The chronicle: firsts, records, milestones, and favourites' lives
  // =====================================================================

  isFav(id: number) {
    return this.favs.has(id);
  }

  /** Every registry event goes to the news. */
  private hookNews() {
    this.reg.onEvent = (id, day, kind, arg) => this.news.event(id, day, kind, arg);
  }

  /** Add to the chronicle; favourites' news is also shown as it happens. */
  chron(parts: (string | number)[], fav = false, big = false) {
    // Headlines (records, firsts, the economy, mayors) are news too; favourites' lines repeat their events.
    if (!fav) this.news.add(NEWS.HEADLINE, 0, 0, parts);
    this.chronicle.push(big ? { day: this.clock.day, parts, fav, big } : { day: this.clock.day, parts, fav });
    // Everyday news fades; milestones and favourites' lives stay.
    if (this.chronicle.length > 6000) {
      let drop = 1000;
      this.chronicle = this.chronicle.filter((e) => e.big || e.fav || drop-- <= 0);
    }
    if (fav && !this.isFast()) this.post({ type: 'note', parts: this.resolve(parts) });
  }

  /** A country with people in it from the start (or by birth) has no "first settlers". */
  settled(r: Region | undefined) {
    const c = r ? this.countryOf(r) : -1;
    if (c >= 0) this.firsts.add(`country:${c}`);
  }

  private first(key: string) {
    if (this.firsts.has(key)) return false;
    this.firsts.add(key);
    return true;
  }

  noteDeathAge(age: number) {
    this.deathAgeRing[this.deathAgeN++ % this.deathAgeRing.length] = Math.min(255, age);
  }

  onBirth(baby: Person, mother: Person, father: Person) {
    this.news.add(NEWS.BIRTH, baby.id, mother.id);
    const g = this.reg.gen[baby.id];
    this.settled(this.regions.get(baby.regionId));
    if (this.first('birth')) this.chron([baby.id, ' is born: the first baby of this world'], false, true);
    if (g > this.maxGen) {
      this.maxGen = g;
      // The founder this child descends from along the longest line.
      let a = baby.id;
      while (this.reg.gen[a] > 1) {
        const m = this.reg.mother[a], f = this.reg.father[a];
        a = m && this.reg.gen[m] === this.reg.gen[a] - 1 ? m : f && this.reg.gen[f] === this.reg.gen[a] - 1 ? f : m || f;
        if (!a) break;
      }
      if (g >= 3 && a) this.chron([baby.id, ` is born, ${descWord(g - 1)} of `, a, `: generation ${g} begins`], false, true);
    }
    const fav = this.isFav(mother.id) || this.isFav(father.id);
    if (fav) this.chron([this.isFav(mother.id) ? mother.id : father.id, ` had a baby ${baby.sex === 'F' ? 'girl' : 'boy'}, `, baby.id], true);
    for (const gp of [this.reg.mother[mother.id], this.reg.father[mother.id], this.reg.mother[father.id], this.reg.father[father.id]])
      if (gp && this.isFav(gp) && !fav) this.chron([gp, ` has a new grandchild, `, baby.id], true);
  }

  onDeath(p: Person, age: number) {
    this.news.add(NEWS.DEATH, p.id, age);
    this.noteDeathAge(age);
    this.centTold.delete(p.id);
    if (this.first('death')) this.chron([p.id, ` dies aged ${age}: the first death of this world`], false, true);
    const rec = this.records.oldestEver;
    if (!rec || age > rec.age) {
      this.records.oldestEver = { id: p.id, age };
      if (age >= 95) this.chron([p.id, ` dies aged ${age}, the oldest anyone has ever lived`], this.isFav(p.id), true);
    }
    if (this.isFav(p.id)) this.chron([p.id, ` died aged ${age} in ${this.where(p.regionId)}`], true);
    if (p.partnerId != null && this.isFav(p.partnerId)) {
      const spouse = this.reg.has(p.id, FLAG.MARRIED) ? (p.sex === 'F' ? 'wife' : 'husband') : 'partner';
      this.chron([p.partnerId, ` lost their ${spouse} `, p.id], true);
    }
  }

  onMarried(wife: Person, husband: Person) {
    if (this.first('wedding')) this.chron([wife.id, ' and ', husband.id, ' marry: the first wedding'], false, true);
    if (this.isFav(wife.id) || this.isFav(husband.id)) this.chron([wife.id, ' married ', husband.id], true);
  }

  onSplit(a: Person, b: Person, married: boolean) {
    if (married && this.first('divorce')) this.chron([a.id, ' and ', b.id, ' divorce: the first divorce'], false, true);
    if (this.isFav(a.id) || this.isFav(b.id)) this.chron([a.id, married ? ' and ' : ' split up with ', b.id, married ? ' divorced' : ''], true);
  }

  onPaired(a: Person, b: Person) {
    if (this.first('couple')) this.chron([a.id, ' and ', b.id, ' become the first couple'], false, true);
    if (this.isFav(a.id) || this.isFav(b.id)) this.chron([this.isFav(a.id) ? a.id : b.id, ' got together with ', this.isFav(a.id) ? b.id : a.id], true);
  }

  onMigrate(unit: Person[], from: Region | undefined, to: Region) {
    const today = this.clock.day;
    const fc = from ? this.countryOf(from) : -1, tc = this.countryOf(to);
    const abroad = fc !== tc && tc >= 0;
    for (const m of unit) {
      this.reg.event(m.id, today, EV.MOVED, to.id);
      if (abroad) this.reg.event(m.id, today, EV.ABROAD, to.id);
    }
    const lead = unit[0];
    if (abroad && this.first(`country:${tc}`)) {
      const who: (string | number)[] = unit.length > 1 ? [`The ${lead.last} family (`, lead.id, ')'] : [lead.id];
      this.chron([...who, ` ${unit.length > 1 ? 'are' : 'is'} the first to settle in ${this.countryName(to)}, in ${this.label(to)}`], false, true);
    }
    if (from) {
      const km = haversine(from.placeLng, from.placeLat, to.placeLng, to.placeLat) / 1000;
      const rec = this.records.farthest;
      if (!rec || km > rec.km) this.records.farthest = { id: lead.id, km, from: this.where(from.id), to: this.where(to.id) };
    }
    const fav = unit.find((m) => this.isFav(m.id));
    if (fav) this.chron([fav.id, ` moved to ${this.where(to.id)}`], true);
  }

  /** Round birthdays already told (a life check window can see the same one twice). */
  private centTold = new Map<number, number>();
  centenarian(p: Person, age: number) {
    if ((this.centTold.get(p.id) ?? 0) >= age) return;
    this.centTold.set(p.id, age);
    this.chron([p.id, ` turns ${age}`], this.isFav(p.id));
  }

  private resolve(parts: (string | number)[]): (string | PersonRef)[] {
    return parts.map((x) => (typeof x === 'number' ? this.ref(x) : x));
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
  /** Spawns placed on a town whose map is still arriving: they happen the moment it's in. */
  private pendingSpawns = new Map<number, Parameters<Sim['spawn']>[0][]>();

  spawn(m: { lng: number; lat: number; buildingId?: number; age?: number; sex?: 'M' | 'F'; count?: number; first?: string; last?: string }) {
    const r = this.regions.at(m.lng, m.lat);
    if (!r.detail) {
      let l = this.pendingSpawns.get(r.id);
      if (!l) this.pendingSpawns.set(r.id, (l = []));
      l.push(m);
      r.pinned = true;
      r.lastWanted = performance.now();
      return;
    }
    const rng = this.rng;
    const n = Math.max(1, Math.round(m.count ?? 1));
    const first = m.first?.trim(), last = m.last?.trim();
    const flags = FLAG.SPAWNED | (first || last ? FLAG.CUSTOM : 0);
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
        first: first || firstName(rng, sex, pool),
        last: last || surnameFor(familyName(rng, pool), sex),
        household: hh,
        at: null,
        pos: [m.lng + rng.range(-s, s), m.lat + rng.range(-s, s) * 0.7],
        regionId: home ? home.regionId : r.id,
        flags,
      });
      if (home) this.ensureAssignments(p);
      else unhoused.push([p]);
      ids.push(p.id);
    }
    this.pinIfNew(r);
    this.settled(r);
    this.singlesStale = true;
    if (unhoused.length) {
      // Whoever finds no home here heads for towns with room.
      for (const [p] of relocate(this, unhoused, r, [m.lng, m.lat])) this.ensureAssignments(p);
    }
    townEconomy(this);
    this.post({ type: 'spawned', ids: ids.length <= 1 ? ids : [] });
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
    const people = placeFamilies(this, r, families, rng, [m.lng, m.lat], FLAG.SPAWNED);
    this.pinIfNew(r);
    this.settled(r);
    this.singlesStale = true;
    const homeless = people.filter((p) => !p.housed).length;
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

  setFavorite(id: number, on: boolean) {
    if (!this.reg.known(id)) return;
    this.reg.set(id, FLAG.FAVORITE, on);
    if (on) this.favs.add(id);
    else this.favs.delete(id);
    this.postFavorites();
  }

  // =====================================================================
  // Output to the main thread
  // =====================================================================

  /** Real time until which drives off the map may be laid on newly arrived roads (per snapshot). */
  replanUntil = 0;

  postSnapshot() {
    this.replanUntil = performance.now() + 6;
    const A = this.awake;
    // Only those in or near the view are drawn (everyone moves on all the same).
    const v = this.regions.view;
    let vx0 = -Infinity, vy0 = -Infinity, vx1 = Infinity, vy1 = Infinity;
    if (v) {
      const px = (v.bbox[2] - v.bbox[0]) * 0.25, py = (v.bbox[3] - v.bbox[1]) * 0.25;
      if (v.zoom < CONFIG.peopleZoom) vx0 = vy0 = Infinity;
      else [vx0, vy0, vx1, vy1] = [v.bbox[0] - px, v.bbox[1] - py, v.bbox[2] + px, v.bbox[3] + py];
    }
    const cap = A.length;
    const pos = new Float64Array(cap * 2);
    const meta = new Uint8Array(cap);
    const ids = new Int32Array(cap);
    const heading = new Uint8Array(cap);
    const now = this.now;
    let n = 0;
    let follow: [number, number] | null = null;
    for (let k = 0; k < cap; k++) {
      const p = A[k];
      if (p.away) continue;
      const i = n++;
      let car = 0;
      if (p.path) {
        const P = p.path;
        const s = (p.pathIdx = pathPos(P, now - p.departT, pos, i * 2, p.pathIdx));
        // Faster than anyone walks: they're driving (the walk to and from the car is on foot).
        if (s < P.cum.length - 1 && now - p.departT > 0 && now - p.departT < P.total) {
          const dt = P.cum[s + 1] - P.cum[s];
          const k = Math.cos(P.pts[s * 2 + 1] * (Math.PI / 180));
          const dx = (P.pts[s * 2 + 2] - P.pts[s * 2]) * k, dy = P.pts[s * 2 + 3] - P.pts[s * 2 + 1];
          if (dt > 0 && Math.hypot(dx, dy) * 111320 > dt * 2.5) {
            car = 64;
            heading[i] = Math.round(((Math.atan2(dx, dy) / (2 * Math.PI)) * 256 + 256) % 256) & 255;
          }
        }
      } else {
        const b = p.at != null ? this.buildings.get(p.at) : undefined;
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
      p.x = pos[i * 2];
      p.y = pos[i * 2 + 1];
      if (p.id === this.followId) follow = [p.x, p.y];
      if (p.x < vx0 || p.x > vx1 || p.y < vy0 || p.y > vy1) {
        n--;
        continue;
      }
      meta[i] = STAGE_IDX[p.lifeStage] | (STATES.indexOf(p.state) << 3) | car;
      ids[i] = p.id;
    }
    // Households moving between towns off the map: a car on the road, a plane in the air.
    const T = this.transit;
    const trips = new Float64Array(T.length * 4);
    const tripIds = new Int32Array(T.length);
    const tripSize = new Uint8Array(T.length);
    let tripN = 0;
    for (const hh of T) {
      if (!hh.migrating || hh.arriveAt == null || now < hh.departAt || now >= hh.arriveAt || !hh.members.size) continue;
      const tp = transitPos(this, hh);
      if (tp.how === 2 || tp.hidden) continue;
      const j = tripN++;
      trips[j * 4] = tp.pos[0];
      trips[j * 4 + 1] = tp.pos[1];
      trips[j * 4 + 2] = tp.heading;
      trips[j * 4 + 3] = tp.how;
      let lead = -1;
      for (const id of hh.members) {
        lead = id;
        break;
      }
      tripIds[j] = lead;
      tripSize[j] = Math.min(255, hh.members.size);
      if (this.followId != null && hh.members.has(this.followId)) follow = tp.pos;
    }
    this.post({ type: 'snapshot', t: now, n, pos, meta, ids, heading, trips, tripN, tripIds, tripSize, follow }, [pos.buffer, meta.buffer, ids.buffer, heading.buffer, trips.buffer, tripIds.buffer, tripSize.buffer]);
  }

  clockState(): ClockMsg {
    return {
      type: 'clock',
      date: this.clock.format(),
      year: this.clock.year,
      speed: this.clock.speed,
      paused: this.clock.paused,
      skip: this.skipLeft > 0 ? { done: 1 - this.skipLeft / this.skipTotal, years: Math.round(this.skipTotal / (365.2425 * DAY)), label: this.skipLabel } : null,
      lagging: this.lagging,
      loading: this.loadHold > 0,
    };
  }

  postClock() {
    this.post(this.clockState());
  }

  private hhCount = 0;
  private hhCountAt = -Infinity;
  postStats() {
    // While skipping, the day steps keep the census fresh enough.
    if (!this.isFast() && performance.now() - this.cen.at > 400) this.census(false);
    const c = this.cen;
    // Counting a million households twice a second is wasted work: once every few seconds will do.
    const now = performance.now();
    if (now - this.hhCountAt > 4000) {
      this.hhCountAt = now;
      let n = 0;
      for (const hh of this.households.values()) if (hh.members.size) n++;
      this.hhCount = n;
    }
    const households = this.hhCount;
    const msg: StatsMsg = {
      type: 'stats',
      year: this.clock.year,
      activePop: c.n - c.migrating,
      worldPop: c.n,
      migrating: c.migrating,
      births: this.yearBirths,
      deaths: this.yearDeaths,
      lastBirths: this.lastYearBirths,
      lastDeaths: this.lastYearDeaths,
      employment: c.adults ? c.employed / c.adults : 0,
      avgAge: c.n ? c.ageSum / c.n : 0,
      households,
      everLived: this.reg.count,
      generations: this.maxGen,
      countries: c.countries,
      towns: c.towns,
      favorites: this.favs.size,
      stages: c.stages,
      history: this.worldHistory.slice(-120),
    };
    this.post(msg);
  }

  postRegions() {
    const list: Region[] = [];
    for (const r of this.regions.all()) if (r.state === 'ACTIVE' || r.loading || r.residents > 0) list.push(r);
    const n = list.length;
    const ids = new Int32Array(n), lng = new Float64Array(n), lat = new Float64Array(n);
    const pop = new Float32Array(n), state = new Uint8Array(n), growth = new Float32Array(n);
    const labels: string[] = [];
    const active: RegionsMsg['active'] = [];
    for (let i = 0; i < n; i++) {
      const r = list[i];
      ids[i] = r.id;
      lng[i] = r.placePop > 0 ? r.placeLng : r.center[0];
      lat[i] = r.placePop > 0 ? r.placeLat : r.center[1];
      const p = r.residents;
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
    // Towns: every grid cell under one town's name (in one country) together, drawn at the town.
    const tm = new Map<string, { id: number; lng: number; lat: number; pop: number; name: string; best: number }>();
    for (const r of list) {
      if (r.residents <= 0) continue;
      const name = this.label(r);
      const key = this.townKey(r);
      // The cell holding the town's own place point (the biggest one) stands for it.
      const rank = r.placePop > 0 ? r.placePop + 1e9 : r.residents;
      const t = tm.get(key);
      if (!t) tm.set(key, { id: r.id, lng: r.placePop > 0 ? r.placeLng : r.center[0], lat: r.placePop > 0 ? r.placeLat : r.center[1], pop: r.residents, name, best: rank });
      else {
        t.pop += r.residents;
        if (rank > t.best) {
          t.best = rank;
          t.id = r.id;
          t.lng = r.placePop > 0 ? r.placeLng : r.center[0];
          t.lat = r.placePop > 0 ? r.placeLat : r.center[1];
        }
      }
    }
    const tl = [...tm.values()];
    const towns: RegionsMsg['towns'] = {
      n: tl.length,
      ids: Int32Array.from(tl, (t) => t.id),
      lng: Float64Array.from(tl, (t) => t.lng),
      lat: Float64Array.from(tl, (t) => t.lat),
      pop: Float32Array.from(tl, (t) => t.pop),
      names: tl.map((t) => t.name),
    };
    const msg: RegionsMsg = { type: 'regions', n, ids, lng, lat, pop, state, growth, labels, active, flows, towns };
    this.post(msg, [ids.buffer, lng.buffer, lat.buffer, pop.buffer, state.buffer, growth.buffer, towns.ids.buffer, towns.lng.buffer, towns.lat.buffer, towns.pop.buffer]);
  }

  // =====================================================================
  // Inspectors
  // =====================================================================

  /** "Hy-Vee (workplace)", from the building if loaded, else from what's remembered of it. */
  buildingLabel(id: number): string {
    const b = this.buildings.get(id);
    if (b) {
      const kind = KIND_NAMES[b.kind];
      return b.name ? `${b.name} (${kind.toLowerCase()})` : kind;
    }
    return this.ghosts.get(id)?.label ?? 'elsewhere';
  }

  private bRef(id: number | null): { id: number; label: string; pos?: [number, number] } | undefined {
    if (id == null) return undefined;
    const b = this.buildings.get(id);
    if (b) return { id, label: this.buildingLabel(id), pos: b.pos };
    const g = this.ghosts.get(id);
    return { id, label: g?.label ?? 'elsewhere', pos: g ? [g.x, g.y] : undefined };
  }

  ref(id: number): PersonRef {
    const reg = this.reg;
    if (!reg.known(id)) return { id, name: 'Someone', alive: false };
    const today = this.clock.day;
    const alive = reg.death[id] === ALIVE;
    const age = Math.floor(((alive ? today : reg.death[id]) - reg.birth[id]) / YEAR_DAYS);
    return {
      id,
      name: reg.name(id),
      age,
      alive,
      sex: reg.sex(id),
      spawned: reg.has(id, FLAG.SPAWNED),
      fav: reg.has(id, FLAG.FAVORITE),
      note: alive ? undefined : `died ${Clock.dateOf(reg.death[id], this.clock.startYear)}`,
    };
  }

  /** Whether a married b (and they never divorced). */
  marriedTo(a: number, b: number): boolean {
    const reg = this.reg;
    let wed = false;
    for (const e of reg.events(a)) {
      if (e.arg !== b) continue;
      if (e.kind === EV.MARRIED) wed = true;
      else if (e.kind === EV.DIVORCED) wed = false;
    }
    return wed;
  }

  /** The family name someone had right after the name change on `day`. */
  private nameAfter(id: number, day: number): string {
    const reg = this.reg;
    for (const e of reg.events(id)) if (e.kind === EV.NAME && e.day > day) return reg.strings[e.arg];
    return reg.lastName(id);
  }

  private dateOf(day: number) {
    return Clock.dateOf(day, this.clock.startYear);
  }

  /** What someone is doing in words: "At work · Hy-Vee (workplace)". */
  doing(p: Person): string {
    if (p.state === 'MIGRATING') {
      const t = p.migrationTargetRegion != null ? this.regions.get(p.migrationTargetRegion) : undefined;
      const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
      if (!t) return 'Moving';
      if (!hh || hh.arriveAt == null) return `${p.path ? 'Driving' : 'Moving'} to ${this.where(t.id)}`;
      const tp = transitPos(this, hh);
      const how = tp.how === 1 ? 'Flying' : tp.how === 2 ? `At ${tp.at ?? 'the airport'}, on the way` : tp.how === 3 ? 'At sea' : tp.how === 4 ? 'On the train' : 'Driving';
      return `${how} to ${this.where(t.id)}`;
    }
    if (p.prisonUntil > this.clock.day) return 'In prison';
    if (p.sickUntil > this.clock.day) return 'In hospital';
    let state: string = p.state, b = p.at;
    if (p.aslot < 0) {
      const c = this.clock;
      const g = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
      state = g.state;
      b = g.b;
    }
    if (p.path && p.state === 'COMMUTING') return `${p.path.dist > 1500 && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') ? 'Driving' : 'On the way'} to ${this.buildingLabel(p.pathTarget!)}`;
    const place = (id: number | null, pending: boolean, town: string) => (id != null ? this.buildingLabel(id) : pending ? town : '');
    const town = this.label(this.regions.get(p.regionId) ?? this.regions.at(p.x, p.y));
    switch (state) {
      case 'AT_WORK':
        return `At work · ${place(b ?? p.workId, p.workPending, town)}`;
      case 'AT_SCHOOL':
        return `At school · ${place(b ?? p.schoolId, p.schoolPending, town)}`;
      case 'AT_LEISURE':
        return `Out · ${b != null ? this.buildingLabel(b) : town}`;
      case 'SLEEPING':
        return p.housed ? 'Asleep at home' : 'Asleep';
      case 'AT_HOME':
        return p.housed ? 'At home' : 'No home';
      default:
        return STATE_TEXT[state] ?? state;
    }
  }

  /** Today's routine as segments, and the next change from now. */
  private schedule(p: Person): { day: DaySegment[]; next: PersonInfo['next'] } {
    const c = this.clock;
    const day = c.day, weekend = c.weekend, now = c.minuteOfDay;
    const segs: DaySegment[] = [];
    let cur: { state: string; b: number | null } | null = null;
    for (let m = 0; m < 1440; m++) {
      const g = goalFor(this, p, m, day, weekend);
      if (!cur || g.state !== cur.state || g.b !== cur.b) {
        if (segs.length) segs[segs.length - 1].to = m;
        cur = { state: g.state, b: g.b };
        segs.push({ from: m, to: 1440, state: g.state, label: g.b != null && g.b !== p.homeId ? this.buildingLabel(g.b) : undefined });
      }
    }
    // The next change: later today, or else tomorrow morning.
    let next: PersonInfo['next'] = null;
    const nowSeg = segs.find((s) => now >= s.from && now < s.to);
    const after = segs.find((s) => s.from > now);
    const verb = (s: DaySegment) => {
      switch (s.state) {
        case 'AT_WORK': return `Goes to work${s.label ? ` at ${s.label}` : ''}`;
        case 'AT_SCHOOL': return `Goes to school${s.label ? ` at ${s.label}` : ''}`;
        case 'AT_LEISURE': return `Goes out${s.label ? ` to ${s.label}` : ''}`;
        case 'SLEEPING': return 'Goes to bed';
        case 'AT_HOME': return nowSeg?.state === 'SLEEPING' ? 'Wakes up' : 'Heads home';
        default: return STATE_TEXT[s.state] ?? s.state;
      }
    };
    if (after) next = { text: verb(after), at: fmtTime(after.from), inMin: after.from - now };
    else {
      const t = this.clock.weekday === 6 ? false : this.clock.weekday + 1 >= 5;
      for (let m = 0; m < 1440; m++) {
        const g = goalFor(this, p, m, day + 1, t);
        if (g.state !== nowSeg?.state || g.b !== (cur?.b ?? null)) {
          next = { text: verb({ from: m, to: m, state: g.state, label: g.b != null && g.b !== p.homeId ? this.buildingLabel(g.b) : undefined }), at: `${fmtTime(m)} tomorrow`, inMin: 1440 - now + m };
          break;
        }
      }
      // Leave the leisure plan for today as it was.
      goalFor(this, p, now, day, weekend);
    }
    return { day: segs, next };
  }

  /** The story of a life, oldest first. */
  private story(id: number): StoryLine[] {
    const reg = this.reg;
    const out: (StoryLine & { d: number })[] = [];
    const where = (rid: number) => (rid >= 0 ? this.where(rid) : '');
    const born = reg.birth[id];
    const ps = reg.parents(id).map((x) => this.ref(x));
    out.push({ d: born, date: this.dateOf(born), text: `Born${where(reg.bornIn[id]) ? ` in ${where(reg.bornIn[id])}` : ''}${reg.has(id, FLAG.SPAWNED) ? ' (spawned)' : ''}`, refs: ps });
    let why = 0;
    for (const e of reg.events(id)) {
      let text = '', refs: PersonRef[] | undefined;
      if (e.kind === EV.WHY) {
        why = e.arg;
        continue;
      }
      if (e.kind === EV.MOVED) {
        text = `Moved to ${where(e.arg)}`;
        const code = why & 7, about = why >>> 3;
        if (code) {
          text += ` ${whyText(code)}`;
          if ((code === WHY.FAMILY || code === WHY.WITH) && about && reg.known(about)) refs = [this.ref(about)];
        }
        why = 0;
      }
      else if (e.kind === EV.LEFT_HOME) text = 'Moved out of the family home';
      else if (e.kind === EV.PAIRED) {
        text = 'Got together with';
        refs = [this.ref(e.arg)];
      } else if (e.kind === EV.MARRIED) {
        text = 'Married';
        refs = [this.ref(e.arg)];
      } else if (e.kind === EV.DIVORCED) {
        text = 'Divorced';
        refs = [this.ref(e.arg)];
      } else if (e.kind === EV.BROKE_UP) {
        text = 'Split up with';
        refs = [this.ref(e.arg)];
      } else if (e.kind === EV.NAME) {
        const next = this.nameAfter(id, e.day);
        text = `Took the name ${next}`;
        if (next === reg.birthName(id)) text = `Went back to the name ${next}`;
      } else if (e.kind === EV.JOB) text = this.jobText(reg.strings[e.arg]);
      else if (e.kind === EV.WHY_STUDY) {
        why = WHY.STUDY;
        continue;
      } else if (e.kind === EV.GRADUATED) {
        const lvl = e.arg & 7, at = e.arg >>> 3;
        text = lvl <= EDU.HIGH ? 'Finished high school' : `Earned a ${EDU_NAMES[lvl].toLowerCase()}${at ? ` at ${reg.strings[at]}` : ''}`;
      } else if (e.kind === EV.COLLEGE) {
        const lvl = e.arg & 7, at = e.arg >>> 3;
        text = `Started a ${EDU_NAMES[lvl].toLowerCase()}${at ? ` at ${reg.strings[at]}` : ''}`;
      } else if (e.kind === EV.DROPPED_OUT) {
        const at = e.arg >>> 3;
        text = `Left ${at ? reg.strings[at] : 'college'} without finishing`;
      } else if (e.kind === EV.PROMOTED) text = `Promoted to ${reg.strings[e.arg].toLowerCase()}`;
      else if (e.kind === EV.LAID_OFF) text = e.arg ? `Lost their job (${reg.strings[e.arg]})` : 'Lost their job';
      else if (e.kind === EV.QUIT) text = 'Quit their job';
      else if (e.kind === EV.FOUNDED) text = `Opened ${reg.strings[e.arg]}`;
      else if (e.kind === EV.BANKRUPT) text = `${reg.strings[e.arg]} went bust`;
      else if (e.kind === EV.TOOK_OVER) text = `Took over the family business, ${reg.strings[e.arg]}`;
      else if (e.kind === EV.BOUGHT_BIZ) text = `Bought ${reg.strings[e.arg]}`;
      else if (e.kind === EV.ELECTED) text = `Elected mayor of ${reg.strings[e.arg]}`;
      else if (e.kind === EV.LOST_VOTE) text = `Ran for mayor of ${reg.strings[e.arg]} and lost`;
      else if (e.kind === EV.ILL) text = `Fell ill: ${reg.strings[e.arg]}`;
      else if (e.kind === EV.DISABLED) text = 'Left with a disability';
      else if (e.kind === EV.CRIME) text = `Committed ${reg.strings[e.arg]}`;
      else if (e.kind === EV.CONVICTED) text = `Convicted of ${reg.strings[e.arg]}`;
      else if (e.kind === EV.PRISON) text = `Sent to prison: ${reg.strings[e.arg]}`;
      else if (e.kind === EV.RELEASED) text = 'Released from prison';
      else if (e.kind === EV.VICTIM) text = `Victim of ${reg.strings[e.arg]}`;
      else if (e.kind === EV.KILLED && reg.known(e.arg)) {
        text = 'Killed';
        refs = [this.ref(e.arg)];
      } else if (e.kind === EV.MURDERED && reg.known(e.arg)) {
        text = 'Killed by';
        refs = [this.ref(e.arg)];
      }
      else if (e.kind === EV.MET) {
        text = `Met their partner ${MET_TEXT[e.arg] ?? ''}`;
        refs = undefined;
      } else if (e.kind === EV.FEUD && reg.known(e.arg)) {
        text = 'Fought the other heirs over the estate of';
        refs = [this.ref(e.arg)];
      }
      else if (e.kind === EV.EVICTED) text = `Evicted${where(e.arg) ? ` in ${where(e.arg)}` : ''}`;
      else if (e.kind === EV.BOUGHT_HOME) text = `Bought a home for $${(e.arg * 1000).toLocaleString('en-US')}`;
      else if (e.kind === EV.PAID_OFF) text = 'Paid off the mortgage';
      else if (e.kind === EV.INHERITED && reg.known(e.arg)) {
        text = 'Inherited from';
        refs = [this.ref(e.arg)];
      } else continue;
      out.push({ d: e.day, date: this.dateOf(e.day), text, refs });
    }
    for (const k of reg.kids(id)) {
      out.push({ d: reg.birth[k], date: this.dateOf(reg.birth[k]), text: reg.sex(k) === 'F' ? 'Daughter born' : 'Son born', refs: [this.ref(k)] });
    }
    // Partners who died before them.
    const end = reg.death[id];
    for (const e of reg.events(id))
      if (e.kind === EV.PAIRED && reg.known(e.arg) && reg.death[e.arg] !== ALIVE && reg.death[e.arg] < end && !reg.splitBy(id, e.arg, reg.death[e.arg])) {
        const spouse = this.marriedTo(id, e.arg) ? (reg.sex(e.arg) === 'F' ? 'wife' : 'husband') : 'partner';
        out.push({ d: reg.death[e.arg], date: this.dateOf(reg.death[e.arg]), text: `Lost their ${spouse}`, refs: [this.ref(e.arg)] });
      }
    if (end !== ALIVE) {
      const age = Math.floor((end - born) / YEAR_DAYS);
      out.push({ d: end, date: this.dateOf(end), text: `Died aged ${age}${where(reg.diedIn[id]) ? ` in ${where(reg.diedIn[id])}` : ''}` });
    }
    out.sort((a, b) => a.d - b.d);
    return out.map(({ date, text, refs }) => ({ date, text, refs }));
  }

  personInfo(id: number): PersonInfo | null {
    const reg = this.reg;
    if (!reg.known(id)) return null;
    const today = this.clock.day;
    const p = this.persons.get(id);
    const alive = !!p;
    const mother = reg.mother[id], father = reg.father[id];
    const siblings = new Set<number>();
    const grand = new Set<number>();
    for (const par of [mother, father]) {
      if (!par) continue;
      for (const c of reg.kids(par)) if (c !== id) siblings.add(c);
      for (const g of reg.parents(par)) grand.add(g);
    }
    const kids = reg.kids(id);
    let grandkids = 0;
    for (const k of kids) grandkids += reg.nKids[k];
    const desc = reg.descendants(id);
    let livingDesc = 0;
    for (const d of desc) if (reg.death[d] === ALIVE) livingDesc++;
    let ancestors = 0, founders = 0;
    reg.forAncestors(id, (a) => {
      ancestors++;
      if (reg.has(a, FLAG.SPAWNED)) founders++;
    });
    const partnerNow = p ? p.partnerId : null;
    const latest = reg.partner[id];
    let partnerSince: string | undefined;
    let marriedSince: string | undefined;
    const exes = new Set<number>();
    for (const e of reg.events(id)) {
      if (e.kind === EV.PAIRED && e.arg === latest) partnerSince = this.dateOf(e.day);
      else if (e.kind === EV.MARRIED && e.arg === partnerNow) marriedSince = this.dateOf(e.day);
      else if (e.kind === EV.DIVORCED || e.kind === EV.BROKE_UP) exes.add(e.arg);
    }
    if (partnerNow != null) exes.delete(partnerNow);
    const birthName = reg.birthName(id);
    const born = reg.birth[id];
    const end = alive ? today : reg.death[id];
    const towns = new Set<number>([reg.bornIn[id]]);
    // The last move (and why), for "since" and years in town.
    let movedDay = born, movedWhy = 0, why = 0;
    for (const e of reg.events(id)) {
      if (e.kind === EV.WHY) why = e.arg;
      else if (e.kind === EV.MOVED) {
        towns.add(e.arg);
        movedDay = e.day;
        movedWhy = why;
        why = 0;
      }
    }
    const info: PersonInfo = {
      type: 'personInfo',
      id,
      alive,
      name: reg.name(id),
      sex: reg.sex(id),
      age: Math.floor((end - born) / YEAR_DAYS),
      ageDays: end - born,
      born: this.dateOf(born),
      bornIn: reg.bornIn[id] >= 0 ? this.where(reg.bornIn[id]) : '',
      gen: reg.gen[id],
      spawned: reg.has(id, FLAG.SPAWNED),
      custom: reg.has(id, FLAG.CUSTOM),
      favorite: reg.has(id, FLAG.FAVORITE),
      household: [],
      partner: partnerNow != null ? this.ref(partnerNow) : null,
      partnerSince: partnerNow != null && partnerNow === latest ? partnerSince : undefined,
      married: partnerNow != null && reg.has(id, FLAG.MARRIED),
      marriedSince,
      latePartner: latest && latest !== partnerNow && !reg.isAlive(latest) && !reg.splitBy(id, latest, reg.death[latest]) ? this.ref(latest) : null,
      exes: [...exes].map((x) => this.ref(x)),
      birthName: birthName !== reg.lastName(id) ? birthName : undefined,
      parents: reg.parents(id).map((x) => this.ref(x)),
      children: kids.map((x) => this.ref(x)),
      siblings: [...siblings].map((x) => this.ref(x)),
      grandparents: [...grand].map((x) => this.ref(x)),
      counts: { kids: kids.length, grandkids, desc: desc.length, livingDesc, siblings: siblings.size, moves: reg.moves[id], towns: towns.size, ancestors, founders, yearsHere: Math.max(0, Math.floor((end - movedDay) / YEAR_DAYS)) },
      story: this.story(id),
      path: null,
      pos: null,
      awake: false,
    };
    if (!p) {
      info.died = this.dateOf(reg.death[id]);
      info.diedIn = reg.diedIn[id] >= 0 ? this.where(reg.diedIn[id]) : '';
      let edu = 0, job = '';
      for (const e of reg.events(id)) {
        if (e.kind === EV.GRADUATED) edu = Math.max(edu, e.arg & 7);
        else if (e.kind === EV.JOB) job = reg.strings[e.arg];
        else if (e.kind === EV.PROMOTED && job) job = `${reg.strings[e.arg]}\u0001${job.split('\u0001').pop()}`;
      }
      if (edu || job) {
        const [title, at] = job.includes('\u0001') ? job.split('\u0001') : ['', job];
        info.money = { edu: EDU_NAMES[edu], job: title || undefined, where: at || undefined, wage: 0, working: false, status: '', exp: 0, aptitude: '', income: 0, peak: 0, cash: 0, loan: 0, hungry: false };
      }
      return info;
    }
    const daysToBirthday = YEAR_DAYS - ((today - born) % YEAR_DAYS);
    info.birthdayIn = daysToBirthday;
    info.stage = p.lifeStage;
    info.state = p.state;
    info.doing = this.doing(p);
    info.awake = p.aslot >= 0 && !p.away;
    info.where = this.where(p.regionId);
    const r = this.regions.get(p.regionId);
    info.region = r ? { id: r.id, label: this.label(r) } : undefined;
    info.home = this.bRef(p.homeId);
    info.homeless = !p.housed;
    info.work = this.bRef(p.workId) ?? (p.workPending ? { id: 0, label: `in ${info.region?.label ?? 'town'}` } : undefined);
    info.school = this.bRef(p.schoolId) ?? (p.schoolPending ? { id: 0, label: `in ${info.region?.label ?? 'town'}` } : undefined);
    const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
    if (hh) info.household = [...hh.members].filter((m) => m !== id).map((m) => this.ref(m));
    if (movedDay !== born) {
      const code = movedWhy & 7, about = movedWhy >>> 3;
      const s: (string | PersonRef)[] = [`Since ${this.clock.yearOfDay(movedDay)}`];
      if (code) {
        s.push(` · moved here ${whyText(code)}`);
        if ((code === WHY.FAMILY || code === WHY.WITH) && about && reg.known(about)) s.push(' ', this.ref(about));
      }
      info.settled = s;
    } else if (reg.bornIn[id] === p.regionId) info.settled = ['Born here'];
    // What they live on.
    const partner = p.partnerId != null ? this.persons.get(p.partnerId) : undefined;
    const earns = (q?: Person) => !!q && (q.workId != null || q.workPending);
    if (p.lifeStage === 'ADULT') info.income = earns(p) ? 'Wage' : earns(partner) ? "Partner's wage" : p.unemployedMonths > 0 ? `Savings · out of work ${p.unemployedMonths} mo` : 'Savings';
    else if (p.lifeStage === 'RETIRED') info.income = earns(partner) ? "Pension and partner's wage" : 'Pension';
    else if (p.lifeStage === 'STUDENT') info.income = 'Supported by family';
    info.money = this.moneyOf(p, hh);
    info.life = this.lifeOf(p, hh);
    if (p.state !== 'MIGRATING') {
      const s = this.schedule(p);
      info.day = s.day;
      info.next = s.next;
      info.nowMin = this.clock.minuteOfDay;
    }
    // Where to find them: on the map, on the road or in the air, else their routine's building, else their town.
    const trip = p.state === 'MIGRATING' && hh?.arriveAt != null ? hh : undefined;
    if (trip) {
      const t = trip.targetRegion != null ? this.regions.get(trip.targetRegion) : undefined;
      info.pos = transitPos(this, trip).pos;
      info.destination = t ? this.where(t.id) : undefined;
      const left = trip.arriveAt! - this.now;
      const h = Math.floor(left / 3600), m = Math.round((left % 3600) / 60);
      info.eta = left <= 60 ? 'arriving' : h ? `${h} h ${m} min` : `${m} min`;
    } else if (p.aslot >= 0 && !p.away) info.pos = [p.x, p.y];
    else {
      const c = this.clock;
      const g = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
      info.pos = (g.b != null ? this.bRef(g.b)?.pos : undefined) ?? this.homePos(p);
    }
    if (p.path) {
      info.path = p.path.pts.slice();
      const left = p.departT + p.path.total - this.now;
      info.eta = left > 0 ? `${Math.max(1, Math.round(left / 60))} min` : 'arriving';
      if (p.state === 'MIGRATING') {
        const t = p.migrationTargetRegion != null ? this.regions.get(p.migrationTargetRegion) : undefined;
        info.destination = t ? this.where(t.id) : undefined;
      } else info.destination = this.buildingLabel(p.pathTarget!);
    }
    return info;
  }

  /** Someone's schooling, work and money, and their household's month. */
  private moneyOf(p: Person, hh: Household | undefined): PersonInfo['money'] {
    const today = this.clock.day;
    const age = p.ageYears(today);
    const r = this.regions.get(p.regionId);
    const e = econOf(this, r);
    const work = working(p);
    const t = p.talent;
    const aptitude = t >= 0.85 ? 'Gifted' : t >= 0.65 ? 'Bright' : t >= 0.35 ? 'Average' : t >= 0.15 ? 'Below average' : 'Struggles';
    let status = '';
    if (p.lifeStage === 'INFANT') status = 'Baby';
    else if (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT') status = 'At school';
    else if (p.study) status = 'Studying';
    else if (p.lifeStage === 'RETIRED') status = 'Retired';
    else if (work) status = 'Working';
    else if (p.prisonUntil > today) status = 'In prison';
    else if (p.health & 2) status = 'Unable to work';
    else status = p.unemployedMonths > 0 ? `Looking for work · ${p.unemployedMonths} mo` : 'Looking for work';
    const studying = p.study
      ? `${EDU_NAMES[p.study]} · ${p.studyAt ? this.reg.strings[p.studyAt] : 'college'} · ${Math.max(0, Math.ceil((p.studyEnd - today) / YEAR_DAYS))} ${Math.ceil((p.studyEnd - today) / YEAR_DAYS) === 1 ? 'year' : 'years'} left`
      : undefined;
    let where: string | undefined;
    if (p.workId != null) where = this.buildingLabel(p.workId);
    else if (p.workPending) where = `in ${this.label(r ?? this.regions.at(p.x, p.y))}`;
    const own = budgetOf(this, { members: new Set([p.id]), regionId: p.regionId, tenure: TENURE.OWNED, price: 0, mortgage: 0 } as unknown as Household, [p]);
    const out: PersonInfo['money'] = {
      edu: age < 18 && !p.edu ? (p.lifeStage === 'INFANT' ? '—' : 'In school') : EDU_NAMES[p.edu],
      studying,
      job: p.occ >= 0 && age >= 16 ? JOBS[p.occ][0] : undefined,
      where,
      wage: p.wage,
      working: work,
      status,
      exp: Math.floor(p.exp),
      aptitude,
      income: own.wages + own.pensions + own.benefits,
      peak: p.peak,
      cash: p.cash,
      loan: p.loan,
      hungry: p.hungry >= 3,
    };
    if (hh) {
      const b = budgetOf(this, hh);
      out.hh = {
        size: hh.members.size,
        income: b.income, wages: b.wages, pensions: b.pensions, benefits: b.benefits, tax: b.tax,
        housing: b.housing, food: b.food, transport: b.transport, tuition: b.tuition, other: b.other, loans: b.loans, spend: b.spend,
        savings: householdCash(this, hh),
        tenure: hh.regionId == null ? 'No home' : hh.tenure === TENURE.RENT ? 'Rents' : hh.tenure === TENURE.MORTGAGE ? 'Owns, with a mortgage' : 'Owns outright',
        homeValue: hh.tenure !== TENURE.RENT ? homeValue(this, hh) : b.rent * 12 * 17,
        mortgage: hh.mortgage,
        rent: b.rent,
        fed: hh.fed,
        arrears: hh.arrears,
      };
    }
    void e;
    return out;
  }

  /** A business for the panels. */
  bizInfo(b: Business): BizInfo {
    return {
      id: b.id, name: b.name, sector: SECTOR_NAMES[b.sector] ?? '',
      owner: b.owner ? this.ref(b.owner) : null, founder: b.founder ? this.ref(b.founder) : null,
      founded: this.clock.yearOfDay(b.founded), gen: b.gen,
      staff: b.staff, revenue: b.revenue, profit: b.profit, drawn: b.drawn, cash: b.cash, building: b.building,
      town: this.where(b.region),
    };
  }

  /** Character, friends, health, the law, business, property and office. */
  private lifeOf(p: Person, hh: Household | undefined): PersonLife {
    const today = this.clock.day;
    const health: string[] = [];
    if (p.sickUntil > today) health.push('In hospital');
    if (p.health & HEALTH.CHRONIC) health.push('Long-term condition');
    if (p.health & HEALTH.DISABLED) health.push('Disability');
    const out: PersonLife = {
      traits: traitList(p),
      friends: friendsOf(this, p).map((f) => ({ ref: this.ref(f.q.id), how: MET_TEXT[f.how] })),
      health,
      record: p.record,
      shares: sharesValue(this, p),
      worth: netWorth(this, p, hh),
    };
    if (p.prisonUntil > today) out.prison = `In prison until ${this.dateOf(p.prisonUntil)}`;
    const bid = p.owns || p.biz;
    const b = bid ? this.businesses.get(bid) : undefined;
    if (b) out.business = this.bizInfo(b);
    else if (working(p) && p.occ >= 0 && !p.biz) {
      const s = JOBS[p.occ][1];
      if (s === SECTOR.GOVERNMENT || s === SECTOR.SCHOOL || s === SECTOR.UNIVERSITY || s === SECTOR.HEALTH) out.employer = s === SECTOR.GOVERNMENT ? 'The government' : 'Public sector';
    }
    if (hh?.landlord && hh.tenure === TENURE.RENT) out.landlord = this.ref(hh.landlord);
    if (p.homes) {
      const lr = this.regions.get(p.homesAt);
      out.homesLet = { n: p.homes, town: lr ? this.label(lr) : '', value: p.homes * townRent(this, lr, 2) * 12 * 17 };
    }
    if (this.reg.lastEvent(p.id, EV.ELECTED) > 0) for (const g of this.govs.values()) if (g.mayor === p.id) {
      out.mayor = `Mayor of ${g.town} since ${this.clock.yearOfDay(g.since)}`;
      break;
    }
    if (p.origin >= 0) out.origin = ['Grew up poor', 'Grew up with little', 'Grew up middle class', 'Grew up comfortable', 'Grew up rich'][p.origin];
    if (p.state === 'MIGRATING' && hh?.arriveAt != null) {
      const tp = transitPos(this, hh);
      out.travel = hh.plan ? hh.plan.text + (tp.at ? ` · now at ${tp.at}` : '') : undefined;
    }
    return out;
  }

  /** Everyone related by blood to a person (all ancestors and all descendants), plus siblings and partners. */
  familyTree(rootId: number): FamilyTreeMsg | null {
    const reg = this.reg;
    if (!reg.known(rootId)) return null;
    const ids = new Set<number>([rootId]);
    reg.forAncestors(rootId, (a) => ids.add(a));
    for (const d of reg.descendants(rootId)) ids.add(d);
    for (const p of reg.parents(rootId)) for (const s of reg.kids(p)) ids.add(s);
    // Partners and co-parents of everyone shown.
    for (const id of [...ids]) {
      if (reg.partner[id]) ids.add(reg.partner[id]);
      for (const k of reg.kids(id)) {
        if (!ids.has(k)) continue;
        if (reg.mother[k]) ids.add(reg.mother[k]);
        if (reg.father[k]) ids.add(reg.father[k]);
      }
    }
    const year = (day: number) => this.clock.startYear + Math.floor((day + 0) / 365.2425);
    const nodes: TreeNode[] = [];
    for (const id of ids) {
      if (!reg.known(id)) continue;
      const dead = reg.death[id] !== ALIVE;
      nodes.push({
        id,
        first: reg.firstName(id),
        last: reg.lastName(id),
        sex: reg.sex(id),
        born: year(reg.birth[id]),
        died: dead ? year(reg.death[id]) : null,
        age: Math.floor(((dead ? reg.death[id] : this.clock.day) - reg.birth[id]) / YEAR_DAYS),
        spawned: reg.has(id, FLAG.SPAWNED),
        fav: reg.has(id, FLAG.FAVORITE),
        gen: reg.gen[id],
        mother: reg.mother[id],
        father: reg.father[id],
        partner: reg.partner[id],
        kids: reg.kids(id).filter((k) => ids.has(k)).reverse(),
      });
    }
    return { type: 'familyTree', root: rootId, nodes };
  }

  /** A person with what they're up to and where: for lists of people. */
  entry(id: number): FavoriteEntry {
    const ref = this.ref(id);
    const p = this.persons.get(id);
    let pos: [number, number] | null = null;
    if (p) {
      if (p.aslot >= 0 && !p.away) pos = [p.x, p.y];
      else {
        const c = this.clock;
        const g = goalFor(this, p, c.minuteOfDay, c.day, c.weekend);
        pos = (g.b != null ? this.bRef(g.b)?.pos : undefined) ?? this.homePos(p);
      }
    }
    return {
      ...ref,
      doing: p ? this.doing(p) : ref.note ?? '',
      where: p ? this.where(p.regionId) : this.reg.diedIn[id] >= 0 ? this.where(this.reg.diedIn[id]) : '',
      pos,
    };
  }

  favoritesList(): FavoriteEntry[] {
    const out = [...this.favs].map((id) => this.entry(id));
    out.sort((a, b) => Number(b.alive) - Number(a.alive) || a.name.localeCompare(b.name));
    return out;
  }

  /** Everyone who ever lived whose name contains every word of the query: the living first. */
  searchPeople(q: string, max = 500): { total: number; list: FavoriteEntry[] } {
    const reg = this.reg;
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!toks.length) return { total: 0, list: [] };
    if (this.lowFor !== reg.strings) {
      this.lowFor = reg.strings;
      this.lowNames = [];
    }
    const low = this.lowNames;
    for (let i = low.length; i < reg.strings.length; i++) low.push(reg.strings[i].toLowerCase());
    const hits: number[] = [];
    for (let id = 1; id < reg.size; id++) {
      if (reg.birth[id] === UNKNOWN) continue;
      const f = low[reg.first[id]], l = low[reg.last[id]];
      let ok = true;
      for (const t of toks)
        if (!f.includes(t) && !l.includes(t)) {
          ok = false;
          break;
        }
      if (ok) hits.push(id);
    }
    const alive = (id: number) => (reg.death[id] === ALIVE ? 1 : 0);
    hits.sort((a, b) => alive(b) - alive(a) || reg.birth[a] - reg.birth[b]);
    return { total: hits.length, list: hits.slice(0, max).map((id) => this.entry(id)) };
  }

  postFavorites() {
    this.post({ type: 'favorites', list: this.favoritesList() });
  }

  /** The big picture: population, places, records, names, ages, and the chronicle. */
  worldStats(): WorldStatsMsg {
    if (performance.now() - this.cen.at > 400) this.census(false);
    const reg = this.reg;
    const today = this.clock.day;
    const c = this.cen;
    const countries = new Map<number, number>();
    const towns = new Map<string, { n: number; id: number; country: string }>();
    const surnames = new Map<string, number>();
    const pyramid = new Array(BINS * 2).fill(0);
    const gens = new Map<number, number>();
    let oldest: Person | null = null, couples = 0, singles = 0, married = 0, divorced = 0, alone = 0;
    let students = 0, retired = 0, unemployed = 0, homeless = 0;
    for (const p of this.alive) {
      if (reg.has(p.id, FLAG.MARRIED)) married++;
      if (reg.has(p.id, FLAG.DIVORCED)) divorced++;
      if ((p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') && p.householdId != null && this.households.get(p.householdId)?.members.size === 1) alone++;
      const age = Math.floor((today - p.birthDay) / YEAR_DAYS);
      pyramid[(p.sex === 'M' ? 0 : BINS) + Math.min(BINS - 1, Math.floor(age / 5))]++;
      if (!oldest || p.birthDay < oldest.birthDay) oldest = p;
      surnames.set(p.last, (surnames.get(p.last) ?? 0) + 1);
      const g = reg.gen[p.id];
      gens.set(g, (gens.get(g) ?? 0) + 1);
      if (p.partnerId != null) couples++;
      else if (p.lifeStage === 'ADULT') singles++;
      if (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT') students++;
      else if (p.lifeStage === 'RETIRED') retired++;
      else if (p.lifeStage === 'ADULT' && p.workId == null && !p.workPending) unemployed++;
      if (!p.housed && p.state !== 'MIGRATING') homeless++;
    }
    for (const r of this.regions.all()) {
      if (r.residents <= 0) continue;
      const ci = this.countryOf(r);
      countries.set(ci, (countries.get(ci) ?? 0) + r.residents);
      const key = this.townKey(r);
      const t = towns.get(key);
      if (t) t.n += r.residents;
      else towns.set(key, { n: r.residents, id: r.id, country: this.area(r) });
    }
    // Records across everyone who ever lived.
    let mostKids = 0, mostKidsId = 0, mostMoves = 0, mostMovesId = 0;
    // Most descendants: the strongest candidates by their near family (overall, and among the first
    // generation, whose lines run longest), then counted in full.
    const cands: number[] = [];
    const keep = (i: number) => {
      cands.push(i);
      if (cands.length > 8) {
        cands.sort((a, b) => reg.desc[b] - reg.desc[a]);
        cands.length = 8;
      }
    };
    const firstGen: number[] = [];
    for (let i = 1; i < reg.size; i++) {
      if (reg.nKids[i] > mostKids) {
        mostKids = reg.nKids[i];
        mostKidsId = i;
      }
      if (reg.desc[i] && (cands.length < 8 || reg.desc[i] > reg.desc[cands[cands.length - 1]])) keep(i);
      if (reg.gen[i] === 1 && reg.nKids[i]) firstGen.push(i);
      if (reg.moves[i] > mostMoves) {
        mostMoves = reg.moves[i];
        mostMovesId = i;
      }
    }
    firstGen.sort((a, b) => reg.desc[b] - reg.desc[a]);
    let mostDesc = 0, mostDescId = 0;
    for (const i of new Set([...cands.slice(0, 4), ...firstGen.slice(0, 4)])) {
      const n = this.descCount(i);
      if (n > mostDesc) {
        mostDesc = n;
        mostDescId = i;
      }
    }
    let biggest: Household | null = null;
    for (const hh of this.households.values()) if (!biggest || hh.members.size > biggest.members.size) biggest = hh;
    const records: WorldStatsMsg['records'] = [];
    if (oldest) records.push({ label: 'Oldest living', ref: this.ref(oldest.id), value: `${oldest.ageYears(today)} years` });
    const oe = this.records.oldestEver;
    if (oe) records.push({ label: 'Longest life', ref: this.ref(oe.id), value: `${oe.age} years` });
    if (mostKids) records.push({ label: 'Most children', ref: this.ref(mostKidsId), value: `${mostKids}` });
    if (mostDesc) records.push({ label: 'Most descendants', ref: this.ref(mostDescId), value: mostDesc.toLocaleString('en-US') });
    if (mostMoves) records.push({ label: 'Most moves', ref: this.ref(mostMovesId), value: `${mostMoves} towns` });
    const far = this.records.farthest;
    if (far) records.push({ label: 'Farthest move', ref: this.ref(far.id), value: `${Math.round(far.km).toLocaleString('en-US')} km, ${far.from} → ${far.to}` });
    if (biggest && biggest.members.size > 1) {
      const m = this.persons.get(biggest.members.values().next().value!);
      if (m) records.push({ label: 'Biggest household', ref: this.ref(m.id), value: `${biggest.members.size} people` });
    }
    let deathSum = 0;
    const dn = Math.min(this.deathAgeN, this.deathAgeRing.length);
    for (let i = 0; i < dn; i++) deathSum += this.deathAgeRing[i];
    const topN = <T,>(m: Map<T, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    const boys = this.babyBoys.size ? topN(this.babyBoys, 5) : this.lastBabyBoys.slice(0, 5);
    const girls = this.babyGirls.size ? topN(this.babyGirls, 5) : this.lastBabyGirls.slice(0, 5);
    let households = 0, hhPeople = 0;
    for (const hh of this.households.values())
      if (hh.members.size && hh.regionId != null) {
        households++;
        hhPeople += hh.members.size;
      }
    // The latest news, plus favourites' news from further back.
    const recent = this.chronicle.slice(-400);
    const older: ChronEntry[] = [];
    for (let i = this.chronicle.length - 401; i >= 0; i--) if (this.chronicle[i].fav || this.chronicle[i].big) older.push(this.chronicle[i]);
    const chron = [...recent.reverse(), ...older];
    return {
      type: 'worldStats',
      date: this.clock.format(),
      years: Math.max(0, (today - this.startDay) / 365.2425),
      living: c.n,
      ever: reg.count,
      births: this.totalBirths,
      deaths: this.totalDeaths,
      spawned: reg.spawned,
      households,
      avgHousehold: households ? hhPeople / households : 0,
      couples: Math.round(couples / 2),
      married,
      divorced,
      alone,
      favorites: this.favs.size,
      singles,
      avgAge: c.n ? c.ageSum / c.n : 0,
      lifeExp: dn ? deathSum / dn : 0,
      employment: c.adults ? c.employed / c.adults : 0,
      unemployed,
      students,
      retired,
      homeless,
      stages: c.stages,
      gens: [...gens].sort((a, b) => a[0] - b[0]).map(([gen, count]) => ({ gen, count })),
      maxGen: this.maxGen,
      countries: topN(countries, countries.size).map(([ci, count]) => ({ name: this.gaz?.countryName(ci) || 'Unknown', count, id: ci })),
      nCountries: countries.size,
      towns: [...towns.values()].sort((a, b) => b.n - a.n).map((t) => ({ name: this.label(this.regions.get(t.id)!), country: t.country, count: t.n, id: t.id })),
      nTowns: towns.size,
      records,
      surnames: topN(surnames, 8).map(([name, count]) => ({ name, count })),
      boys: boys.map(([name, count]) => ({ name, count })),
      girls: girls.map(([name, count]) => ({ name, count })),
      pyramid,
      // Every year so far, and today.
      history: (this.worldHistory.length && this.worldHistory[this.worldHistory.length - 1].year >= this.clock.simYear ? this.worldHistory : [...this.worldHistory, { year: this.clock.simYear, pop: c.n }]).map((h) => ({ year: this.clock.calYear(h.year), pop: h.pop })),
      chronicle: chron.map((e) => ({ date: this.dateOf(e.day), parts: this.resolve(e.parts), fav: e.fav, big: !!e.big })),
      favs: this.favSummary(),
      econ: this.econSummary(econStats(this, this.alive)),
      ...this.worldEconomy(records),
    };
  }

  /** The world economy, richest families, big businesses and the records money makes. */
  private worldEconomy(records: WorldStatsMsg['records']) {
    const m = this.market;
    const L = this.lifeByIncome;
    const today = this.clock.day;
    let prisoners = 0, landlords = 0;
    let rags: Person | null = null, ragsW = -Infinity, richest: Person | null = null, richW = -Infinity;
    for (const p of this.alive) {
      if (p.prisonUntil > today) prisoners++;
      if (p.homes) landlords++;
      if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
      if (p.origin === 0 || p.origin === 1 || p.cash > ragsW || p.cash > richW) {
        const w = netWorth(this, p);
        if (w > richW) (richW = w), (richest = p);
        if (p.origin === 0 && w > ragsW) (ragsW = w), (rags = p);
      }
    }
    const biz = [...this.businesses.values()].filter((b) => !b.closed);
    const big = biz.slice().sort((a, b) => b.staff - a.staff).slice(0, 10);
    let oldestFam: Business | null = null, longest: Gov | null = null;
    for (const b of biz) if (b.gen > 1 && (!oldestFam || b.founded < oldestFam.founded)) oldestFam = b;
    for (const g of this.govs.values()) if (g.mayor && (!longest || g.since < longest.since)) longest = g;
    if (richest) records.push({ label: 'Richest person', ref: this.ref(richest.id), value: money(richW) });
    if (rags && ragsW > 0) records.push({ label: 'Rags to riches', ref: this.ref(rags.id), value: `Grew up poor, worth ${money(ragsW)}` });
    if (big[0]) records.push({ label: 'Biggest business', ref: big[0].owner ? this.ref(big[0].owner) : undefined, value: `${big[0].name} · ${big[0].staff.toLocaleString('en-US')} staff` });
    if (oldestFam) records.push({ label: 'Oldest family business', ref: oldestFam.owner ? this.ref(oldestFam.owner) : undefined, value: `${oldestFam.name} · since ${this.clock.yearOfDay(oldestFam.founded)}, generation ${oldestFam.gen}` });
    if (longest) records.push({ label: 'Longest-serving mayor', ref: this.ref(longest.mayor), value: `${longest.town} since ${this.clock.yearOfDay(longest.since)}` });
    const dyn = this.dynCache && performance.now() - this.dynCache.at < 10000 ? this.dynCache.list : dynasties(this, 12);
    this.dynCache = { at: performance.now(), list: dyn };
    return {
      market: { phase: PHASE_NAMES[m.phase], growth: m.growth, inflation: m.inflation, cpi: m.cpi, stock: m.stock, stockRet: m.stockRet, reforms: m.reforms, phaseYears: m.phaseYears },
      econHist: { ...this.econHistory, y: this.econHistory.y.map((y) => this.clock.calYear(y)) } as unknown as WorldStatsMsg['econHist'],
      lifeByIncome: Array.from({ length: 5 }, (_, i) => (L[i + 5] >= 5 ? L[i] / L[i + 5] : 0)),
      dynasties: dyn.map((f) => ({ name: f.name, country: this.gaz?.countryName(f.country) ?? '', worth: f.worth, n: f.n, top: this.ref(f.top.id) })),
      businesses: biz.length,
      bigBusinesses: big.map((b) => this.bizInfo(b)),
      prisoners,
      landlords,
    };
  }
  private dynCache: { at: number; list: ReturnType<typeof dynasties> } | null = null;

  /** A town's government, biggest businesses and history. */
  private townExtras(first: Region, set: Set<number>) {
    const g = this.govs.get(govKey(this, first));
    const all = businessesIn(this, set, 100000);
    const out: Partial<PlaceStatsMsg> = { businesses: all.slice(0, 40).map((b) => this.bizInfo(b)), nBusinesses: all.length };
    if (g) {
      out.gov = {
        mayor: g.mayor ? this.ref(g.mayor) : null,
        since: this.clock.yearOfDay(g.since),
        terms: g.terms,
        next: this.clock.yearOfDay(g.next),
        tax: g.tax, areas: AREA_NAMES, spend: g.spend, q: g.q,
        treasury: g.treasury, revenue: g.revenue, crimes: g.crimesLast,
        past: g.past.slice(-8).reverse().map((id) => this.ref(id)),
      };
      out.hist = { ...g.hist, y: g.hist.y.map((y) => this.clock.calYear(y)) } as unknown as PlaceStatsMsg['hist'];
    }
    return out;
  }

  /** Economy figures for the UI, people as references; for a town, its prices and services. */
  econSummary(e: EconStats, place?: Region): EconSummary {
    const out: EconSummary = {
      ...e,
      sectorNames: SECTOR_NAMES,
      richest: e.richest.map((x) => ({ ref: this.ref(x.id), v: x.v })),
      earners: e.earners.map((x) => ({ ref: this.ref(x.id), v: x.v })),
    };
    if (place) {
      const ec = econOf(this, place);
      out.place = { foodPrice: place.foodPrice, foodSupply: place.foodSupply, healthCare: place.healthCare, rent: townRent(this, place, 3), wageLevel: ec.wage, priceIndex: place.priceIndex };
    }
    return out;
  }

  /** Full descendant counts, remembered for a minute (a founder's can take a moment to count). */
  private descCache = new Map<number, { n: number; at: number }>();
  descCount(id: number): number {
    const now = performance.now();
    const c = this.descCache.get(id);
    if (c && now - c.at < 60000) return c.n;
    if (this.descCache.size > 200) this.descCache.clear();
    const n = this.reg.descendants(id).length;
    this.descCache.set(id, { n, at: now });
    return n;
  }

  /** Everyone favourited: how they're doing, where they are, their families, their news. */
  private favSummary(): FavSummary {
    const reg = this.reg;
    const today = this.clock.day;
    let alive = 0, dead = 0, kids = 0, ageSum = 0, couples = 0;
    const desc = new Set<number>();
    const towns = new Map<string, { name: string; country: string; count: number; id: number }>();
    const countries = new Set<number>();
    for (const id of this.favs) {
      kids += reg.nKids[id];
      for (const d of reg.descendants(id)) desc.add(d);
      const p = this.persons.get(id);
      if (!p) {
        dead++;
        continue;
      }
      alive++;
      ageSum += p.ageYears(today);
      if (p.partnerId != null) couples++;
      const r = this.regions.get(p.regionId);
      if (!r) continue;
      const ci = this.countryOf(r);
      countries.add(ci);
      const key = this.townKey(r);
      const t = towns.get(key);
      if (t) t.count++;
      else towns.set(key, { name: this.label(r), country: this.area(r), count: 1, id: r.id });
    }
    let livingDesc = 0;
    for (const d of desc) if (reg.death[d] === ALIVE) livingDesc++;
    const news: ChronEntry[] = [];
    for (let i = this.chronicle.length - 1; i >= 0 && news.length < 60; i--) if (this.chronicle[i].fav) news.push(this.chronicle[i]);
    return {
      alive,
      dead,
      kids,
      descendants: desc.size,
      livingDescendants: livingDesc,
      avgAge: alive ? ageSum / alive : 0,
      couples,
      towns: [...towns.values()].sort((a, b) => b.count - a.count),
      countries: countries.size,
      list: this.favoritesList(),
      news: news.map((e) => ({ date: this.dateOf(e.day), parts: this.resolve(e.parts), fav: true, big: !!e.big })),
    };
  }

  /** Every region of a town (same name, same country), or of a country. */
  private placeRegions(kind: 'town' | 'country', id: number): { set: Set<number>; name: string; ci: number; first: Region | undefined } {
    const set = new Set<number>();
    let name = '', ci = -1, first: Region | undefined;
    if (kind === 'town') {
      const r0 = this.regions.get(id);
      if (!r0) return { set, name, ci, first };
      name = this.label(r0);
      ci = this.countryOf(r0);
      first = r0;
      const key = this.townKey(r0);
      for (const r of this.regions.all()) if ((r.everPopulated || r.residents > 0 || r === r0) && this.countryOf(r) === ci && this.label(r) === name && this.townKey(r) === key) set.add(r.id);
    } else {
      ci = id;
      name = this.gaz?.countryName(ci) || 'Unknown';
      for (const r of this.regions.all()) {
        if (!(r.everPopulated || r.residents > 0) || this.countryOf(r) !== ci) continue;
        set.add(r.id);
        if (!first || r.residents > first.residents) first = r;
      }
    }
    return { set, name, ci, first };
  }

  /** The whole picture of a town or a country, with its people (filtered by `q`, up to `limit`). */
  placeStats(kind: 'town' | 'country' | 'group', id: number, q = '', limit = 300, sort = 'age', group = ''): PlaceStatsMsg | null {
    if (performance.now() - this.cen.at > 400) this.census(false);
    let set: Set<number> | null, name: string, ci: number, first: Region | undefined;
    let pred: GroupFilter['pred'] = null;
    if (kind === 'group') {
      const g = this.groupFilter(group);
      if (g.registry) return this.registryGroup(group, g, q, limit, sort);
      set = g.set;
      name = g.name;
      ci = g.ci;
      first = g.first;
      pred = g.pred;
    } else {
      ({ set, name, ci, first } = this.placeRegions(kind, id));
      if (!first) return null;
    }
    const inGroup = new Map<number, number>();
    const reg = this.reg;
    const today = this.clock.day;
    const pyramid = new Array(BINS * 2).fill(0);
    const stages = [0, 0, 0, 0, 0];
    const gens = new Map<number, number>();
    const surnames = new Map<string, number>();
    const hhs = new Map<number, Person[]>();
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    const matched: Person[] = [];
    const favorites: PersonRef[] = [];
    let living = 0, ageSum = 0, couples = 0, singles = 0, students = 0, retired = 0, unemployed = 0, adults = 0, employed = 0;
    let homeless = 0, spawned = 0, bornHere = 0;
    let oldest: Person | null = null, mostKids: Person | null = null, mostDesc: Person | null = null;
    const members: Person[] = [];
    for (const p of this.alive) {
      // A town counts the people living there; a group counts everyone in it, travellers too.
      if ((set && !set.has(p.regionId)) || (p.state === 'MIGRATING' && kind !== 'group') || (pred && !pred(p.id, p))) continue;
      living++;
      members.push(p);
      if (kind === 'group') inGroup.set(p.regionId, (inGroup.get(p.regionId) ?? 0) + 1);
      const age = Math.floor((today - p.birthDay) / YEAR_DAYS);
      ageSum += age;
      pyramid[(p.sex === 'M' ? 0 : BINS) + Math.min(BINS - 1, Math.floor(age / 5))]++;
      stages[STAGE_IDX[p.lifeStage]]++;
      const g = reg.gen[p.id];
      gens.set(g, (gens.get(g) ?? 0) + 1);
      surnames.set(p.last, (surnames.get(p.last) ?? 0) + 1);
      if (p.partnerId != null) couples++;
      else if (p.lifeStage === 'ADULT') singles++;
      if (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT') students++;
      else if (p.lifeStage === 'RETIRED') retired++;
      else if (p.lifeStage === 'ADULT') {
        adults++;
        if (p.workId != null || p.workPending) employed++;
        else unemployed++;
      }
      if (!p.housed) homeless++;
      if (reg.has(p.id, FLAG.SPAWNED)) spawned++;
      if (set?.has(reg.bornIn[p.id])) bornHere++;
      if (this.favs.has(p.id)) favorites.push(this.ref(p.id));
      if (!oldest || p.birthDay < oldest.birthDay) oldest = p;
      if (!mostKids || reg.nKids[p.id] > reg.nKids[mostKids.id]) mostKids = p;
      if (!mostDesc || reg.desc[p.id] > reg.desc[mostDesc.id]) mostDesc = p;
      if (p.householdId != null) {
        let l = hhs.get(p.householdId);
        if (!l) hhs.set(p.householdId, (l = []));
        l.push(p);
      }
      if (toks.length) {
        const n = p.name.toLowerCase();
        if (!toks.every((t) => n.includes(t))) continue;
      }
      matched.push(p);
    }
    // Years in town: since their last move (or birth).
    const since = (p: Person) => {
      const d = reg.lastEvent(p.id, EV.MOVED);
      return Number.isNaN(d) ? p.birthDay : d;
    };
    // Only the first `limit` are needed: sort numeric keys (key and index packed in one float), then
    // take the top. A whole country of millions sorts in a blink this way.
    const topBy = (key: (p: Person) => number) => {
      const n = matched.length;
      const k = new Float64Array(n);
      for (let i = 0; i < n; i++) k[i] = key(matched[i]) * 16777216 + i;
      k.sort();
      const want = Math.min(n, Math.max(1, limit));
      const out: Person[] = [];
      for (let i = 0; i < want; i++) out.push(matched[((k[i] % 16777216) + 16777216) % 16777216]);
      return out;
    };
    let shown: Person[];
    if (sort === 'name') {
      const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      shown = [...matched].sort((a, b) => cmp(a.last, b.last) || cmp(a.first, b.first)).slice(0, Math.max(1, limit));
    } else if (sort === 'young') shown = topBy((p) => -p.birthDay);
    else if (sort === 'pay') shown = topBy((p) => -(working(p) ? p.wage : 0) / 100);
    else if (sort === 'rich') shown = topBy((p) => -Math.round((p.cash - p.loan) / 100));
    else if (sort === 'newest') {
      // Newcomers: whoever moved in most recently (people born here last).
      shown = topBy((p) => {
        const d = reg.lastEvent(p.id, EV.MOVED);
        return Number.isNaN(d) ? 1e7 : -d;
      });
    } else shown = topBy((p) => p.birthDay);
    const role = (p: Person) => {
      if (!p.housed) return 'No home';
      switch (p.lifeStage) {
        case 'INFANT': return p.ageYears(today) < 2 ? 'Baby' : 'Preschool';
        case 'CHILD':
        case 'STUDENT': return p.schoolId != null ? `School · ${this.buildingLabel(p.schoolId)}` : 'School';
        case 'RETIRED': return 'Retired';
        default: return p.workId != null ? this.buildingLabel(p.workId) : p.workPending ? 'Works locally' : 'Looking for work';
      }
    };
    const people: PlacePerson[] = shown.map((p) => ({
      ...this.ref(p.id),
      role: role(p),
      years: Math.floor((today - since(p)) / YEAR_DAYS),
      job: p.lifeStage === 'ADULT' && p.study ? 'Student' : p.occ >= 0 && working(p) ? JOBS[p.occ][0] : undefined,
      wage: working(p) ? p.wage : undefined,
      worth: p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED' || Math.round(p.cash) !== 0 ? Math.round(p.cash - p.loan) : undefined,
    }));
    // Families: households, biggest first.
    const fams = [...hhs.values()].sort((a, b) => b.length - a.length).slice(0, 200).map((ms) => {
      ms.sort((a, b) => a.birthDay - b.birthDay);
      return { lead: this.ref(ms[0].id), size: ms.length, members: ms.slice(1, 12).map((m) => this.ref(m.id)) };
    });
    let alone = 0, hhPeople = 0;
    for (const ms of hhs.values()) {
      hhPeople += ms.length;
      if (ms.length === 1) alone++;
    }
    // Regions: capacity, this year's and last year's numbers, history (aligned to the latest year).
    const year = { births: 0, deaths: 0, inMig: 0, outMig: 0 }, lastYear = { births: 0, deaths: 0, inMig: 0, outMig: 0 };
    const homes = { cap: 0, used: 0 }, jobs = { cap: 0, used: 0 };
    let histLen = 0;
    const scope = kind === 'group' ? [] : set!;
    for (const rid of scope) {
      const r = this.regions.get(rid)!;
      for (const k of ['births', 'deaths', 'inMig', 'outMig'] as const) {
        year[k] += r.stats[k];
        lastYear[k] += r.lastYear[k];
      }
      homes.cap += r.homeCap;
      homes.used += r.occHomes;
      jobs.cap += r.jobCap;
      jobs.used += r.employed;
      histLen = Math.max(histLen, r.popHistory.length);
    }
    const sum = new Float64Array(histLen);
    for (const rid of scope) {
      const h = this.regions.get(rid)!.popHistory;
      const off = histLen - h.length;
      for (let i = 0; i < h.length; i++) sum[off + i] += h[i];
    }
    const y0 = this.clock.simYear - histLen;
    const history = [...sum].map((pop, i) => ({ year: this.clock.calYear(y0 + i), pop }));
    if (kind !== 'group') history.push({ year: this.clock.calYear(this.clock.simYear), pop: living });
    // Moves in and out, by town (this year and last).
    const cameFrom = new Map<string, { name: string; count: number; id: number }>();
    const leftFor = new Map<string, { name: string; count: number; id: number }>();
    for (const f of kind === 'group' ? [] : this.flows.values()) {
      const a = set!.has(f.from), b = set!.has(f.to);
      if (a === b) continue;
      const other = this.regions.get(a ? f.to : f.from);
      if (!other) continue;
      const nm = kind === 'country' ? this.countryName(other) : this.where(other.id);
      const m = a ? leftFor : cameFrom;
      const e = m.get(nm);
      if (e) e.count += f.count + f.last;
      else m.set(nm, { name: nm, count: f.count + f.last, id: kind === 'country' ? this.countryOf(other) : other.id });
    }
    const top = (m: Map<string, { name: string; count: number; id: number }>) => [...m.values()].filter((x) => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 15);
    // A country's towns.
    const towns: PlaceStatsMsg['towns'] = [];
    let countries: PlaceStatsMsg['countries'];
    if (kind === 'group') {
      const g = this.byTown(inGroup);
      towns.push(...g.towns);
      countries = g.countries;
      if (towns.length) {
        const r = this.regions.get(towns[0].id);
        if (r) first = r;
      }
    } else if (kind === 'country') {
      const tm = new Map<string, { name: string; count: number; id: number }>();
      for (const rid of set!) {
        const r = this.regions.get(rid)!;
        if (r.residents <= 0) continue;
        const nm = this.label(r);
        const e = tm.get(nm);
        if (e) e.count += r.residents;
        else tm.set(nm, { name: nm, count: r.residents, id: r.id });
      }
      towns.push(...[...tm.values()].sort((a, b) => b.count - a.count));
    }
    const records: PlaceStatsMsg['records'] = [];
    if (oldest) records.push({ label: 'Oldest resident', ref: this.ref(oldest.id), value: `${oldest.ageYears(today)} years` });
    if (mostKids && reg.nKids[mostKids.id]) records.push({ label: 'Most children', ref: this.ref(mostKids.id), value: `${reg.nKids[mostKids.id]}` });
    if (mostDesc && reg.desc[mostDesc.id]) records.push({ label: 'Most descendants', ref: this.ref(mostDesc.id), value: this.descCount(mostDesc.id).toLocaleString('en-US') });
    if (people.length && sort === 'newest' && !Number.isNaN(reg.lastEvent(people[0].id, EV.MOVED))) records.push({ label: 'Newest arrival', ref: people[0], value: people[0].years ? `${people[0].years} years ago` : 'this year' });
    if (fams.length && fams[0].size > 1) records.push({ label: 'Biggest household', ref: fams[0].lead, value: `${fams[0].size} people` });
    const topN = <T,>(m: Map<T, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    if (kind === 'group')
      for (const x of people) {
        const p = this.persons.get(x.id);
        const r = p ? this.regions.get(p.regionId) : undefined;
        if (r) x.role = `${this.label(r)} · ${x.role}`;
      }
    return {
      type: 'placeStats',
      kind,
      id,
      group: kind === 'group' ? group : undefined,
      mode: 'living',
      name,
      country: kind === 'town' ? this.gaz?.countryName(ci) ?? '' : '',
      state: kind === 'town' && first ? this.stateName(first) : '',
      countryId: ci,
      date: this.clock.format(),
      regions: set?.size ?? 0,
      pos: first ? [first.placeLng, first.placeLat] : null,
      living,
      households: hhs.size,
      avgHousehold: hhs.size ? hhPeople / hhs.size : 0,
      couples: Math.round(couples / 2),
      singles,
      alone,
      avgAge: living ? ageSum / living : 0,
      employment: adults ? employed / adults : 0,
      unemployed,
      students,
      retired,
      homeless,
      spawned,
      bornHere,
      homes,
      jobs,
      year,
      lastYear,
      stages,
      pyramid,
      gens: [...gens].sort((a, b) => a[0] - b[0]).map(([gen, count]) => ({ gen, count })),
      history,
      surnames: topN(surnames, 15).map(([name, count]) => ({ name, count })),
      families: fams,
      people,
      peopleTotal: matched.length,
      cameFrom: top(cameFrom),
      leftFor: top(leftFor),
      towns,
      countries,
      records,
      favorites,
      econ: this.econSummary(econStats(this, members), kind === 'town' ? first : undefined),
      ...(kind === 'town' && first && set ? this.townExtras(first, set) : {}),
      ...(kind === 'country' && ci >= 0 && this.gaz ? { rules: rulesText(econOf(this, first).rules, (v) => money(v * this.market.wageIdx)) } : {}),
    };
  }

  /** People per region → per town (name + country) and per country, biggest first. */
  private byTown(perRegion: Map<number, number>) {
    const tm = new Map<string, { name: string; country: string; count: number; id: number; best: number }>();
    const cm = new Map<number, { name: string; count: number; id: number }>();
    for (const [rid, n] of perRegion) {
      const r = this.regions.get(rid);
      if (!r) continue;
      const nm = this.label(r), c = this.countryOf(r);
      const key = this.townKey(r);
      const t = tm.get(key);
      if (!t) tm.set(key, { name: nm, country: this.area(r), count: n, id: rid, best: n });
      else {
        t.count += n;
        if (n > t.best) {
          t.best = n;
          t.id = rid;
        }
      }
      if (c >= 0) {
        const e = cm.get(c);
        if (e) e.count += n;
        else cm.set(c, { name: this.gaz?.countryName(c) ?? '', count: n, id: c });
      }
    }
    return {
      towns: [...tm.values()].sort((a, b) => b.count - a.count).map(({ name, country, count, id }) => ({ name, country, count, id })),
      countries: [...cm.values()].sort((a, b) => b.count - a.count),
    };
  }

  /**
   * A group of people from a filter like "gen:3|town:812|age:6:F": who's in it, its name, and
   * whether it needs everyone who ever lived (the dead) rather than only the living.
   */
  private groupFilter(group: string): GroupFilter {
    const reg = this.reg;
    const preds: ((id: number, p: Person | undefined) => boolean)[] = [];
    const words: string[] = [];
    let registry = false, alive: boolean | null = true;
    let set: Set<number> | null = null, where = '', ci = -1, first: Region | undefined;
    const today = this.clock.day;
    const STAGES = ['Babies', 'Children', 'Students', 'Adults', 'Retired'];
    const sid = (x: string) => reg.strId(x);
    for (const part of group.split('|').filter(Boolean)) {
      const [k, a = '', b = ''] = part.split(':');
      switch (k) {
        case 'town':
        case 'country': {
          const pr = this.placeRegions(k, +a);
          set = pr.set;
          ci = pr.ci;
          first = pr.first;
          where = pr.name;
          break;
        }
        case 'all': words.push('Everyone'); break;
        case 'dead': registry = true; alive = false; words.push('Died'); preds.push((id) => reg.death[id] !== ALIVE); break;
        case 'ever': registry = true; alive = null; words.push('Everyone who ever lived'); break;
        case 'born': registry = true; alive = null; words.push('Born in this world'); preds.push((id) => !reg.has(id, FLAG.SPAWNED)); break;
        case 'gen': words.push(+a === 1 ? 'Founders' : `Generation ${a}`); preds.push((id) => reg.gen[id] === +a); break;
        case 'stage': words.push(STAGES[+a] ?? ''); preds.push((_, p) => !!p && STAGE_IDX[p.lifeStage] === +a); break;
        case 'age': {
          const lo = +a * 5;
          const kid = lo < 15;
          words.push(`${b === 'F' ? (kid ? 'Girls' : 'Women') : kid ? 'Boys' : 'Men'} ${+a >= BINS - 1 ? `${lo}+` : `${lo}–${lo + 4}`}`);
          preds.push((id) => {
            const end = reg.death[id] === ALIVE ? today : reg.death[id];
            return reg.sex(id) === b && Math.min(BINS - 1, Math.floor((end - reg.birth[id]) / YEAR_DAYS / 5)) === +a;
          });
          break;
        }
        case 'sex': words.push(a === 'F' ? 'Women and girls' : 'Men and boys'); preds.push((id) => reg.sex(id) === a); break;
        case 'couples': words.push('In a couple'); preds.push((_, p) => p?.partnerId != null); break;
        case 'married': words.push('Married'); preds.push((id, p) => !!p && reg.has(id, FLAG.MARRIED)); break;
        case 'divorced': words.push('Ever divorced'); preds.push((id) => reg.has(id, FLAG.DIVORCED)); break;
        case 'singles': words.push('Single adults'); preds.push((_, p) => !!p && p.partnerId == null && p.lifeStage === 'ADULT'); break;
        case 'working': words.push('Working'); preds.push((_, p) => !!p && p.lifeStage === 'ADULT' && (p.workId != null || p.workPending)); break;
        case 'unemployed': words.push('Looking for work'); preds.push((_, p) => !!p && p.lifeStage === 'ADULT' && p.workId == null && !p.workPending); break;
        case 'school': words.push('In school'); preds.push((_, p) => !!p && (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT')); break;
        case 'retired': words.push('Retired'); preds.push((_, p) => p?.lifeStage === 'RETIRED'); break;
        case 'homeless': words.push('Without a home'); preds.push((_, p) => !!p && !p.housed); break;
        case 'alone':
          words.push('Living alone');
          preds.push((_, p) => !!p && p.householdId != null && this.households.get(p.householdId)?.members.size === 1 && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED'));
          break;
        case 'spawned': words.push('Spawned by you'); preds.push((id) => reg.has(id, FLAG.SPAWNED)); break;
        case 'edu': {
          const lvl = +a;
          words.push(['No diploma', 'High school graduates', "Bachelor's degrees", "Master's degrees", 'Doctorates'][lvl] ?? '');
          preds.push((_, p) => !!p && p.edu === lvl && p.ageYears(today) >= 18);
          break;
        }
        case 'job': {
          const o = +a;
          const title = JOBS[o]?.[0] ?? 'Job';
          words.push(title.endsWith('s') ? title : `${title}s`);
          preds.push((_, p) => !!p && p.occ === o && working(p));
          break;
        }
        case 'sector': words.push(`Working in ${(SECTOR_NAMES[+a] ?? '').toLowerCase()}`); preds.push((_, p) => !!p && working(p) && p.occ >= 0 && JOBS[p.occ][1] === +a); break;
        case 'studying': words.push('At college'); preds.push((_, p) => !!p && p.study > 0); break;
        case 'hungry': words.push('Going hungry'); preds.push((_, p) => !!p && p.hungry >= 3); break;
        case 'owners':
        case 'renters':
        case 'mortgaged': {
          const t = k === 'renters' ? TENURE.RENT : k === 'mortgaged' ? TENURE.MORTGAGE : TENURE.OWNED;
          words.push(k === 'renters' ? 'Renting' : k === 'mortgaged' ? 'Paying a mortgage' : 'Own their home outright');
          preds.push((_, p) => {
            const hh = p?.householdId != null ? this.households.get(p.householdId) : undefined;
            return !!hh && hh.regionId != null && hh.tenure === t;
          });
          break;
        }
        case 'debt': words.push('With student loans'); preds.push((_, p) => !!p && p.loan > 0); break;
        case 'broke': words.push('In debt'); preds.push((_, p) => !!p && p.cash < 0); break;
        case 'rich':
        case 'poor': {
          // Top and bottom tenth of grown-ups by net worth.
          const w: number[] = [];
          const worth = new Map<number, number>();
          for (const p of this.alive) if (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') {
            const v = netWorth(this, p);
            w.push(v);
            worth.set(p.id, v);
          }
          const sorted = Float64Array.from(w).sort();
          const cut = sorted.length ? sorted[Math.floor(sorted.length * (k === 'rich' ? 0.9 : 0.1))] : 0;
          words.push(k === 'rich' ? 'Richest tenth' : 'Poorest tenth');
          preds.push((id, p) => !!p && worth.has(id) && (k === 'rich' ? worth.get(id)! >= cut : worth.get(id)! <= cut));
          break;
        }
        case 'favs': words.push('Favorites'); preds.push((id) => reg.has(id, FLAG.FAVORITE)); break;
        case 'prison': words.push('In prison'); preds.push((_, p) => !!p && p.prisonUntil > today); break;
        case 'record': words.push('With a criminal record'); preds.push((_, p) => !!p && p.record > 0); break;
        case 'bizowners': words.push('Business owners'); preds.push((_, p) => !!p && p.owns > 0); break;
        case 'landlords': words.push('Landlords'); preds.push((_, p) => !!p && p.homes > 0); break;
        case 'investors': words.push('Own shares'); preds.push((_, p) => !!p && p.shares > 0); break;
        case 'disabled': words.push('With a disability'); preds.push((_, p) => !!p && (p.health & HEALTH.DISABLED) !== 0); break;
        case 'ill': words.push('Long-term condition'); preds.push((_, p) => !!p && (p.health & HEALTH.CHRONIC) !== 0); break;
        case 'mayors': {
          words.push('Mayors');
          const ids = new Set<number>();
          for (const g of this.govs.values()) if (g.mayor) ids.add(g.mayor);
          preds.push((id) => ids.has(id));
          break;
        }
        case 'trait': {
          const bit = +a;
          const nm = traitList({ traits: bit } as Person)[0] ?? '';
          words.push(nm);
          preds.push((_, p) => !!p && (p.traits & bit) !== 0);
          break;
        }
        case 'origin': {
          words.push(['Grew up poor', 'Grew up with little', 'Grew up middle class', 'Grew up comfortable', 'Grew up rich'][+a] ?? '');
          preds.push((_, p) => !!p && p.origin === +a);
          break;
        }
        case 'biz': {
          const bz = this.businesses.get(+a);
          words.push(bz ? `Working at ${bz.name}` : 'A business');
          preds.push((_, p) => !!p && p.biz === +a);
          break;
        }
        case 'surname': {
          const x = decodeURIComponent(a), n = sid(x);
          words.push(`The ${x} family`);
          preds.push((id) => reg.last[id] === n);
          break;
        }
        case 'first': {
          const x = decodeURIComponent(a), n = sid(x);
          words.push(`Named ${x}`);
          preds.push((id) => reg.first[id] === n);
          break;
        }
      }
    }
    const name = (words.join(' · ') || 'Everyone') + (where ? ` in ${where}` : '');
    const pred = preds.length ? (id: number, p: Person | undefined) => preds.every((f) => f(id, p)) : null;
    return { registry, alive, set, name, ci, first, pred };
  }

  /** A group that reaches into the past (the dead, everyone ever): read from the registry. */
  private registryGroup(group: string, g: GroupFilter, q: string, limit: number, sort: string): PlaceStatsMsg {
    const reg = this.reg;
    const today = this.clock.day;
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (this.lowFor !== reg.strings) {
      this.lowFor = reg.strings;
      this.lowNames = [];
    }
    const low = this.lowNames;
    for (let i = low.length; i < reg.strings.length; i++) low.push(reg.strings[i].toLowerCase());
    const pyramid = new Array(BINS * 2).fill(0);
    const gens = new Map<number, number>();
    const surnames = new Map<number, number>();
    const perRegion = new Map<number, number>();
    const favorites: PersonRef[] = [];
    let n = 0, alive = 0, dead = 0, ageSum = 0, spawned = 0;
    let longest = 0, oldestLiving = 0, mostKids = 0, mostDesc = 0, mostMoves = 0;
    const matched = new Int32Array(reg.size);
    let m = 0;
    for (let id = 1; id < reg.size; id++) {
      if (reg.birth[id] === UNKNOWN) continue;
      const isAlive = reg.death[id] === ALIVE;
      if (g.alive === false && isAlive) continue;
      const p = isAlive ? this.persons.get(id) : undefined;
      const rid = isAlive ? (p ? p.regionId : -1) : reg.diedIn[id];
      if (g.set && !g.set.has(rid)) continue;
      if (g.pred && !g.pred(id, p)) continue;
      n++;
      const end = isAlive ? today : reg.death[id];
      const age = Math.floor((end - reg.birth[id]) / YEAR_DAYS);
      ageSum += age;
      if (isAlive) alive++;
      else dead++;
      pyramid[(reg.sex(id) === 'M' ? 0 : BINS) + Math.min(BINS - 1, Math.floor(age / 5))]++;
      gens.set(reg.gen[id], (gens.get(reg.gen[id]) ?? 0) + 1);
      surnames.set(reg.last[id], (surnames.get(reg.last[id]) ?? 0) + 1);
      if (rid >= 0) perRegion.set(rid, (perRegion.get(rid) ?? 0) + 1);
      if (reg.has(id, FLAG.SPAWNED)) spawned++;
      if (reg.has(id, FLAG.FAVORITE) && favorites.length < 200) favorites.push(this.ref(id));
      const span = end - reg.birth[id];
      if (!isAlive && (!longest || span > reg.death[longest] - reg.birth[longest])) longest = id;
      if (isAlive && (!oldestLiving || reg.birth[id] < reg.birth[oldestLiving])) oldestLiving = id;
      if (!mostKids || reg.nKids[id] > reg.nKids[mostKids]) mostKids = id;
      if (!mostDesc || reg.desc[id] > reg.desc[mostDesc]) mostDesc = id;
      if (!mostMoves || reg.moves[id] > reg.moves[mostMoves]) mostMoves = id;
      if (toks.length) {
        const f = low[reg.first[id]], l = low[reg.last[id]];
        if (!toks.every((t) => f.includes(t) || l.includes(t))) continue;
      }
      matched[m++] = id;
    }
    // Top of the list only: numeric keys packed with the index, sorted once.
    const key = (id: number) => {
      const end = reg.death[id] === ALIVE ? today : reg.death[id];
      switch (sort) {
        case 'young': return end - reg.birth[id];
        case 'newest': return -(reg.death[id] === ALIVE ? reg.birth[id] : reg.death[id]);
        default: return -(end - reg.birth[id]);
      }
    };
    const want = Math.min(m, Math.max(1, limit));
    let shown: number[];
    if (sort === 'name') {
      const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      shown = [...matched.subarray(0, m)].sort((a, b) => cmp(reg.strings[reg.last[a]], reg.strings[reg.last[b]]) || cmp(reg.strings[reg.first[a]], reg.strings[reg.first[b]])).slice(0, want);
    } else {
      const k = new Float64Array(m);
      for (let i = 0; i < m; i++) k[i] = key(matched[i]) * 16777216 + i;
      k.sort();
      shown = [];
      for (let i = 0; i < want; i++) shown.push(matched[((k[i] % 16777216) + 16777216) % 16777216]);
    }
    const people: PlacePerson[] = shown.map((id) => {
      const p = this.persons.get(id);
      const rid = p ? p.regionId : reg.diedIn[id];
      const at = rid >= 0 ? this.where(rid) : '';
      const role = p ? `${at}${at ? ' · ' : ''}${this.doing(p).split(' · ')[0]}` : `Died ${Clock.dateOf(reg.death[id], this.clock.startYear).replace(/^.*?(\d{4}).*$/, '$1')}${at ? ` in ${at}` : ''}`;
      return { ...this.ref(id), role, years: -1 };
    });
    const { towns, countries } = this.byTown(perRegion);
    const first = towns.length ? this.regions.get(towns[0].id) : undefined;
    const records: PlaceStatsMsg['records'] = [];
    const yrs = (id: number) => Math.floor(((reg.death[id] === ALIVE ? today : reg.death[id]) - reg.birth[id]) / YEAR_DAYS);
    if (longest) records.push({ label: 'Longest life', ref: this.ref(longest), value: `${yrs(longest)} years` });
    if (oldestLiving) records.push({ label: 'Oldest living', ref: this.ref(oldestLiving), value: `${yrs(oldestLiving)} years` });
    if (mostKids && reg.nKids[mostKids]) records.push({ label: 'Most children', ref: this.ref(mostKids), value: `${reg.nKids[mostKids]}` });
    if (mostDesc && reg.desc[mostDesc]) records.push({ label: 'Most descendants', ref: this.ref(mostDesc), value: this.descCount(mostDesc).toLocaleString('en-US') });
    if (mostMoves && reg.moves[mostMoves]) records.push({ label: 'Most moves', ref: this.ref(mostMoves), value: `${reg.moves[mostMoves]}` });
    const zero = { births: 0, deaths: 0, inMig: 0, outMig: 0 };
    return {
      type: 'placeStats',
      kind: 'group',
      id: 0,
      group,
      mode: 'registry',
      name: g.name,
      country: '',
      countryId: g.ci,
      date: this.clock.format(),
      regions: 0,
      pos: first ? [first.placeLng, first.placeLat] : null,
      living: n,
      alive,
      dead,
      households: 0,
      avgHousehold: 0,
      couples: 0,
      singles: 0,
      alone: 0,
      avgAge: n ? ageSum / n : 0,
      employment: 0,
      unemployed: 0,
      students: 0,
      retired: 0,
      homeless: 0,
      spawned,
      bornHere: 0,
      homes: { cap: 0, used: 0 },
      jobs: { cap: 0, used: 0 },
      year: zero,
      lastYear: zero,
      stages: [0, 0, 0, 0, 0],
      pyramid,
      gens: [...gens].sort((a, b) => a[0] - b[0]).map(([gen, count]) => ({ gen, count })),
      history: [],
      surnames: [...surnames].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([sid, count]) => ({ name: reg.strings[sid], count })),
      families: [],
      people,
      peopleTotal: m,
      cameFrom: [],
      leftFor: [],
      towns,
      countries,
      records,
      favorites,
    };
  }

  regionInfo(id: number): RegionInfo | null {
    const r = this.regions.get(id);
    if (!r) return null;
    const pyramid = new Array(BINS * 2).fill(0);
    const today = this.clock.day;
    let pop = 0;
    const surnames = new Map<string, number>();
    for (const p of this.alive) {
      if (p.regionId !== r.id || p.state === 'MIGRATING') continue;
      pop++;
      pyramid[(p.sex === 'M' ? 0 : BINS) + Math.min(BINS - 1, Math.floor(p.ageYears(today) / 5))]++;
      surnames.set(p.last, (surnames.get(p.last) ?? 0) + 1);
    }
    const inflows: { label: string; count: number }[] = [];
    const outflows: { label: string; count: number }[] = [];
    for (const f of this.flows.values()) {
      const w = f.count + f.last;
      if (f.to === id) inflows.push({ label: this.where(f.from), count: w });
      if (f.from === id) outflows.push({ label: this.where(f.to), count: w });
    }
    inflows.sort((a, b) => b.count - a.count);
    outflows.sort((a, b) => b.count - a.count);
    return {
      type: 'regionInfo',
      id,
      label: this.label(r),
      country: this.area(r),
      state: r.state,
      pinned: r.pinned,
      loading: r.loading,
      bbox: r.bbox,
      pop,
      households: Math.max(0, r.occHomes),
      homeCap: Math.round(r.homeCap),
      jobCap: Math.round(r.jobCap),
      schoolCap: Math.round(r.schoolCap),
      capKnown: r.capKnown,
      occHomes: Math.max(0, r.occHomes),
      occJobs: r.detail ? r.occJobs : r.employed,
      stats: { ...r.stats },
      lastYear: { ...r.lastYear },
      pyramid,
      history: r.popHistory.slice(-100),
      inflows: inflows.slice(0, 8),
      outflows: outflows.slice(0, 8),
      surnames: [...surnames].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name, count })),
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
      const home = this.findHome(b.pos, 5000, undefined, b.regionId);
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
      for (const m of hh.members) residents.push(this.ref(m));
    }
    const workers = [...b.workers].map((x) => this.ref(x));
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
      workerRefs: workers,
      jobCap: b.jobCap,
      workers: b.workers.size,
      schoolCap: b.schoolCap,
      students: b.students.size,
      region: this.where(b.regionId),
      pos: b.pos,
      biz: (() => {
        const id = this.bizByBuilding.get(b.id);
        const z = id ? this.businesses.get(id) : undefined;
        return z ? this.bizInfo(z) : undefined;
      })(),
    };
  }

  // =====================================================================
  // Save / load
  // =====================================================================

  save(): Record<string, unknown> {
    const regions = [];
    for (const r of this.regions.all()) {
      if (!(r.homeCap > 0 || r.everPopulated || r.pinned || r.state === 'ACTIVE' || r.occHomes > 0)) continue;
      regions.push({
        id: r.id, state: r.state, pinned: r.pinned,
        homeCap: r.homeCap, jobCap: r.jobCap, schoolCap: r.schoolCap, capKnown: r.capKnown, est: r.est,
        placeName: r.placeName, placePop: r.placePop, placeLng: r.placeLng, placeLat: r.placeLat,
        stats: r.stats, lastYear: r.lastYear, popHistory: r.popHistory, popLastYear: r.popLastYear,
        everPopulated: r.everPopulated, milestone: r.milestone, priceIndex: r.priceIndex, built: r.built,
      });
    }
    // Living people, column by column.
    const P = this.alive;
    const n = P.length;
    const nid = (v: number | null) => (v == null ? NaN : v);
    const people = {
      n,
      id: new Int32Array(n), region: new Int32Array(n), hh: new Int32Array(n), partner: new Int32Array(n), target: new Int32Array(n),
      home: new Float64Array(n), work: new Float64Array(n), school: new Float64Array(n), at: new Float64Array(n),
      x: new Float64Array(n), y: new Float64Array(n), state: new Uint8Array(n), bits: new Uint8Array(n),
      unemp: new Uint16Array(n), press: new Uint16Array(n),
      // Money and schooling.
      talent: new Float32Array(n), edu: new Uint8Array(n), study: new Uint8Array(n), studyEnd: new Int32Array(n), studyAt: new Int32Array(n),
      occ: new Int16Array(n), wage: new Float32Array(n), peak: new Float32Array(n), cash: new Float64Array(n), loan: new Float32Array(n),
      exp: new Float32Array(n), raiseDay: new Int32Array(n), ebits: new Uint8Array(n), hungry: new Uint16Array(n), lastIncome: new Float32Array(n),
      // Character, friends, health, the law, business, property.
      traits: new Uint16Array(n), f0: new Int32Array(n), f1: new Int32Array(n), f2: new Int32Array(n), f3: new Int32Array(n), fk: new Uint8Array(n),
      health: new Uint8Array(n), sickUntil: new Int32Array(n), prisonUntil: new Int32Array(n), record: new Uint8Array(n),
      biz: new Int32Array(n), owns: new Int32Array(n), shares: new Float64Array(n), homes: new Uint16Array(n), homesAt: new Int32Array(n), origin: new Int8Array(n),
    };
    const used = new Set<number>();
    for (let i = 0; i < n; i++) {
      const p = P[i];
      people.id[i] = p.id;
      people.region[i] = p.regionId;
      people.hh[i] = p.householdId ?? 0;
      people.partner[i] = p.partnerId ?? 0;
      people.target[i] = p.migrationTargetRegion ?? -1;
      people.home[i] = nid(p.homeId);
      people.work[i] = nid(p.workId);
      people.school[i] = nid(p.schoolId);
      people.at[i] = nid(p.at);
      people.x[i] = p.x;
      people.y[i] = p.y;
      people.state[i] = STATES.indexOf(p.state);
      people.bits[i] = (p.housed ? 1 : 0) | (p.workPending ? 2 : 0) | (p.schoolPending ? 4 : 0);
      people.unemp[i] = Math.min(65535, p.unemployedMonths);
      people.press[i] = Math.min(65535, p.homePressure);
      people.talent[i] = p.talent;
      people.edu[i] = p.edu;
      people.study[i] = p.study;
      people.studyEnd[i] = p.studyEnd;
      people.studyAt[i] = p.studyAt;
      people.occ[i] = p.occ;
      people.wage[i] = p.wage;
      people.peak[i] = p.peak;
      people.cash[i] = p.cash;
      people.loan[i] = p.loan;
      people.exp[i] = p.exp;
      people.raiseDay[i] = p.raiseDay;
      people.ebits[i] = p.ebits;
      people.hungry[i] = Math.min(65535, Math.round(p.hungry));
      people.lastIncome[i] = p.lastIncome;
      people.traits[i] = p.traits;
      people.f0[i] = p.f0;
      people.f1[i] = p.f1;
      people.f2[i] = p.f2;
      people.f3[i] = p.f3;
      people.fk[i] = p.fk;
      people.health[i] = p.health;
      people.sickUntil[i] = p.sickUntil;
      people.prisonUntil[i] = p.prisonUntil;
      people.record[i] = Math.min(255, p.record);
      people.biz[i] = p.biz;
      people.owns[i] = p.owns;
      people.shares[i] = p.shares;
      people.homes[i] = Math.min(65535, p.homes);
      people.homesAt[i] = p.homesAt;
      people.origin[i] = p.origin;
      for (const b of [p.homeId, p.workId, p.schoolId]) if (b != null) used.add(b);
    }
    const H = [...this.households.values()].filter((h) => h.members.size);
    const m = H.length;
    const hhs = {
      n: m, id: new Int32Array(m), region: new Int32Array(m), home: new Float64Array(m), reserved: new Float64Array(m),
      migrating: new Uint8Array(m), target: new Int32Array(m),
      depart: new Float64Array(m), arrive: new Float64Array(m), fromLng: new Float64Array(m), fromLat: new Float64Array(m), why: new Uint8Array(m),
      tenure: new Uint8Array(m), price: new Float64Array(m), mortgage: new Float64Array(m), lastBudget: new Int32Array(m), arrears: new Float32Array(m), fed: new Float32Array(m),
      landlord: new Int32Array(m), buyIdx: new Float64Array(m), mode: new Uint8Array(m),
    };
    H.forEach((h, i) => {
      hhs.id[i] = h.id;
      hhs.region[i] = h.regionId ?? -1;
      hhs.home[i] = nid(h.homeId);
      hhs.reserved[i] = nid(h.reservedHome);
      hhs.migrating[i] = h.migrating ? 1 : 0;
      hhs.target[i] = h.targetRegion ?? -1;
      hhs.depart[i] = h.departAt;
      hhs.arrive[i] = h.arriveAt ?? NaN;
      hhs.fromLng[i] = h.fromLng;
      hhs.fromLat[i] = h.fromLat;
      // A trip being driven on the map: keep its timing, so after a reload it carries on off the
      // map and ends when the drive would have (rather than at once).
      if (h.migrating && h.arriveAt == null) {
        for (const id of h.members) {
          const q = this.persons.get(id);
          if (!q?.path) continue;
          hhs.depart[i] = q.departT;
          hhs.arrive[i] = q.departT + q.path.total;
          hhs.fromLng[i] = q.path.pts[0];
          hhs.fromLat[i] = q.path.pts[1];
          break;
        }
      }
      hhs.why[i] = h.why;
      hhs.tenure[i] = h.tenure;
      hhs.price[i] = h.price;
      hhs.mortgage[i] = h.mortgage;
      hhs.lastBudget[i] = h.lastBudget;
      hhs.arrears[i] = h.arrears;
      hhs.fed[i] = h.fed;
      hhs.landlord[i] = h.landlord;
      hhs.buyIdx[i] = h.buyIdx;
      hhs.mode[i] = h.mode;
    });
    // What's remembered of every building someone uses: from memory, or from the loaded buildings.
    const ghosts: { id: number; x: number; y: number; r: number; label: string }[] = [];
    for (const id of used) {
      const b = this.buildings.get(id);
      if (b) ghosts.push({ id, x: b.cx, y: b.cy, r: b.regionId, label: this.buildingLabel(id) });
      else {
        const g = this.ghosts.get(id);
        if (g) ghosts.push({ id, ...g });
      }
    }
    return {
      format: SAVE_FORMAT,
      version: 2,
      seed: this.seed,
      rng: this.rng.state(),
      clock: { t: this.clock.t, acc: this.clock.acc, startYear: this.clock.startYear },
      startDay: this.startDay,
      limit: this.limit,
      speed: this.clock.speed,
      nextHouseholdId: this.nextHouseholdId,
      yearBirths: this.yearBirths,
      yearDeaths: this.yearDeaths,
      lastYearBirths: this.lastYearBirths,
      lastYearDeaths: this.lastYearDeaths,
      totalBirths: this.totalBirths,
      totalDeaths: this.totalDeaths,
      babyBoys: [...this.babyBoys],
      babyGirls: [...this.babyGirls],
      lastBabyBoys: this.lastBabyBoys,
      lastBabyGirls: this.lastBabyGirls,
      deathAges: { ring: this.deathAgeRing.slice(), n: this.deathAgeN },
      worldHistory: this.worldHistory,
      chronicle: this.chronicle,
      firsts: [...this.firsts],
      records: this.records,
      maxGen: this.maxGen,
      popMilestone: this.popMilestone,
      regions,
      tiles: [...this.regions.tilesLoaded],
      placesApplied: [...this.regions.placesApplied],
      citiesApplied: [...this.regions.citiesApplied],
      reg: this.reg.save(),
      people,
      households: hhs,
      ghosts,
      flows: [...this.flows.values()],
      society: {
        market: this.market,
        businesses: [...this.businesses.values()].filter((b) => !b.closed),
        nextBizId: this.nextBizId,
        govs: [...this.govs.values()].map((g) => ({ ...g, region: g.region })),
        econHistory: this.econHistory,
        lifeByIncome: Array.from(this.lifeByIncome),
      },
    };
  }

  /** Replace the whole world with a saved one. Detail reloads from the IndexedDB cache. */
  load(s: Record<string, any>) {
    this.held = false;
    if (s.format !== SAVE_FORMAT) throw new Error('Not a World Sim save file.');
    this.reset(s.seed ?? CONFIG.seed);
    // A resumed world runs at once: its people live on while their towns load in the background.
    this.started = true;
    this.rng = new Rng(s.rng);
    this.clock = new Clock(s.clock.startYear ?? CONFIG.startYear);
    this.clock.t = s.clock.t;
    this.clock.acc = s.clock.acc ?? 0;
    this.lastDay = this.clock.day;
    this.startDay = s.startDay ?? 0;
    this.limit = s.limit ?? null;
    this.nextHouseholdId = s.nextHouseholdId;
    this.yearBirths = s.yearBirths ?? 0;
    this.yearDeaths = s.yearDeaths ?? 0;
    this.lastYearBirths = s.lastYearBirths ?? 0;
    this.lastYearDeaths = s.lastYearDeaths ?? 0;
    this.totalBirths = s.totalBirths ?? 0;
    this.totalDeaths = s.totalDeaths ?? 0;
    this.babyBoys = new Map(s.babyBoys ?? []);
    this.babyGirls = new Map(s.babyGirls ?? []);
    this.lastBabyBoys = s.lastBabyBoys ?? [];
    this.lastBabyGirls = s.lastBabyGirls ?? [];
    if (s.deathAges) {
      this.deathAgeRing.set(s.deathAges.ring);
      this.deathAgeN = s.deathAges.n;
    }
    this.worldHistory = s.worldHistory ?? [];
    this.chronicle = s.chronicle ?? [];
    this.firsts = new Set(s.firsts ?? []);
    if (s.records) this.records = s.records;
    this.maxGen = s.maxGen ?? 1;
    this.popMilestone = s.popMilestone ?? 0;
    for (const t of s.placesApplied ?? []) this.regions.placesApplied.add(t);
    for (const t of s.citiesApplied ?? []) this.regions.citiesApplied.add(t);
    for (const x of s.regions) {
      const r = this.regions.getOrCreate(x.id);
      // Nothing is loaded yet: every town starts out dormant.
      r.state = x.state === 'UNLOADED' ? 'UNLOADED' : 'AGGREGATE';
      r.pinned = x.pinned;
      r.homeCap = x.homeCap;
      r.jobCap = x.jobCap;
      r.schoolCap = x.schoolCap;
      r.capKnown = x.capKnown;
      r.est = x.est ?? 0;
      r.placeName = x.placeName;
      r.placePop = x.placePop;
      r.placeLng = x.placeLng;
      r.placeLat = x.placeLat;
      r.stats = x.stats;
      r.lastYear = x.lastYear;
      r.popHistory = x.popHistory;
      r.popLastYear = x.popLastYear;
      r.everPopulated = x.everPopulated;
      r.milestone = x.milestone ?? 0;
      r.priceIndex = x.priceIndex ?? 1;
      r.built = x.built ?? 0;
      r.detail = false;
      r.lastWanted = performance.now();
      this.regions.touchCapacity(r);
    }
    this.regions.activeChanged();
    const so = s.society;
    if (so) {
      this.market = { ...newMarket(), ...so.market };
      this.nextBizId = so.nextBizId ?? 1;
      for (const b of so.businesses ?? []) {
        this.businesses.set(b.id, b);
        const k = b.region * 16 + b.sector;
        let l = this.bizIndex.get(k);
        if (!l) this.bizIndex.set(k, (l = []));
        l.push(b);
        if (b.building != null) this.bizByBuilding.set(b.building, b.id);
      }
      for (const g of so.govs ?? []) this.govs.set(g.key, g);
      if (so.econHistory) this.econHistory = { ...newEconHistory(), ...so.econHistory };
      if (so.lifeByIncome) this.lifeByIncome.set(so.lifeByIncome);
    }
    if ((s.version ?? 1) >= 2) this.loadPeople(s);
    else this.loadLegacy(s);
    // A world from before character, friends and markets: everyone gets a character, the
    // established some shares; businesses, governments and the rest start at the next year's turn.
    if (!so) this.giveSociety();
    for (const f of s.flows ?? []) this.flows.set(`${f.from}>${f.to}`, f);
    // Trips carry on off the map (one that was being driven on the map, too: its route isn't kept,
    // but its timing is); only a trip from a save that never kept either finishes now.
    for (const hh of [...this.households.values()]) {
      if (!hh.migrating) continue;
      if (hh.arriveAt != null) {
        this.transit.push(hh);
        for (const id of hh.members) {
          const m = this.persons.get(id);
          if (m) {
            m.state = 'MIGRATING';
            m.migrationTargetRegion = hh.targetRegion;
            m.path = null;
          }
        }
      } else arriveHousehold(this, hh);
    }
    for (let i = 1; i < this.reg.size; i++) if (this.reg.has(i, FLAG.FAVORITE)) this.favs.add(i);
    // A loaded world starts at normal speed, whatever it was saved at.
    this.setSpeed(CONFIG.speed.default);
    this.singlesStale = true;
    this.census(true);
    townEconomy(this);
    // Countries people already live in have had their first settlers.
    for (const r of this.regions.all()) if (r.residents > 0) this.settled(r);
    for (const t of s.tiles ?? []) {
      this.regions.tilesRequested.add(t);
      this.post({ type: 'needTile', id: t, bbox: this.regions.tileGrid.bbox(t) });
    }
  }

  private loadPeople(s: Record<string, any>) {
    this.reg = Registry.load(s.reg);
    this.hookNews();
    const reg = this.reg;
    for (const g of s.ghosts ?? []) this.ghosts.set(g.id, { x: g.x, y: g.y, r: g.r, label: g.label });
    const H = s.households;
    const nul = (v: number) => (Number.isNaN(v) ? null : v);
    for (let i = 0; i < H.n; i++) {
      const hh = new Household(H.id[i]);
      hh.regionId = H.region[i] >= 0 ? H.region[i] : null;
      hh.homeId = nul(H.home[i]);
      hh.reservedHome = nul(H.reserved[i]);
      hh.migrating = H.migrating[i] === 1;
      hh.targetRegion = H.target[i] >= 0 ? H.target[i] : null;
      if (H.arrive && hh.migrating && !Number.isNaN(H.arrive[i])) {
        hh.departAt = H.depart[i];
        hh.arriveAt = H.arrive[i];
        hh.fromLng = H.fromLng[i];
        hh.fromLat = H.fromLat[i];
        hh.why = H.why[i];
      }
      if (H.tenure) {
        hh.tenure = H.tenure[i];
        hh.price = H.price[i];
        hh.mortgage = H.mortgage[i];
        hh.lastBudget = H.lastBudget[i];
        hh.arrears = H.arrears[i];
        hh.fed = H.fed[i];
      } else hh.lastBudget = this.clock.day;
      if (H.landlord) {
        hh.landlord = H.landlord[i];
        hh.buyIdx = H.buyIdx[i] || 1;
        hh.mode = H.mode[i];
      }
      this.households.set(hh.id, hh);
      if (hh.regionId != null) this.regions.getOrCreate(hh.regionId).occHomes++;
    }
    const P = s.people;
    const today = this.clock.day;
    for (let i = 0; i < P.n; i++) {
      const id = P.id[i];
      const p = new Person(id, reg.sex(id), reg.birth[id]);
      p.first = reg.firstName(id);
      p.last = reg.lastName(id);
      p.regionId = P.region[i];
      p.householdId = P.hh[i] || null;
      p.partnerId = P.partner[i] || null;
      p.migrationTargetRegion = P.target[i] >= 0 ? P.target[i] : null;
      p.homeId = nul(P.home[i]);
      p.workId = nul(P.work[i]);
      p.schoolId = nul(P.school[i]);
      p.at = nul(P.at[i]);
      p.x = P.x[i];
      p.y = P.y[i];
      p.state = STATES[P.state[i]] ?? 'AT_HOME';
      p.housed = (P.bits[i] & 1) !== 0;
      p.workPending = (P.bits[i] & 2) !== 0;
      p.schoolPending = (P.bits[i] & 4) !== 0;
      p.unemployedMonths = P.unemp[i];
      p.homePressure = P.press[i];
      p.lifeStage = stageFor(p.ageYears(today));
      if (P.edu) {
        p.talent = P.talent[i];
        p.edu = P.edu[i];
        p.study = P.study[i];
        p.studyEnd = P.studyEnd[i];
        p.studyAt = P.studyAt[i];
        p.occ = P.occ[i];
        p.wage = P.wage[i];
        p.peak = P.peak[i];
        p.cash = P.cash[i];
        p.loan = P.loan[i];
        p.exp = P.exp[i];
        p.raiseDay = P.raiseDay[i];
        p.ebits = P.ebits[i];
        p.hungry = P.hungry[i];
        p.lastIncome = P.lastIncome[i];
        p.econInit = true;
      }
      if (P.traits) {
        p.traits = P.traits[i];
        p.f0 = P.f0[i];
        p.f1 = P.f1[i];
        p.f2 = P.f2[i];
        p.f3 = P.f3[i];
        p.fk = P.fk[i];
        p.health = P.health[i];
        p.sickUntil = P.sickUntil[i];
        p.prisonUntil = P.prisonUntil[i];
        p.record = P.record[i];
        p.biz = P.biz[i];
        p.owns = P.owns[i];
        p.shares = P.shares[i];
        p.homes = P.homes[i];
        p.homesAt = P.homesAt[i];
        p.origin = P.origin[i];
      }
      p.slot = this.alive.length;
      this.alive.push(p);
      this.persons.set(id, p);
      if (p.householdId != null) this.households.get(p.householdId)?.members.add(id);
    }
    // A world from before money: everyone gets a past to match their age, families their homes.
    if (!P.edu) this.giveEconomy();
    for (const [id, hh] of this.households) if (!hh.members.size) {
      if (hh.regionId != null) this.regions.getOrCreate(hh.regionId).occHomes--;
      this.households.delete(id);
    }
  }

  /** People from a world before character: traits (children after their parents), and shares for the established. */
  giveSociety() {
    const order = [...this.alive].sort((a, b) => a.birthDay - b.birthDay);
    const today = this.clock.day;
    for (const p of order) {
      if (p.traits) continue;
      rollTraits(this, p, this.persons.get(this.reg.mother[p.id]), this.persons.get(this.reg.father[p.id]));
      const age = p.ageYears(today);
      if (age >= 30 && p.cash > 0) {
        const put = p.cash * ((p.traits & TRAIT.FRUGAL ? 0.5 : 0.3) * (age >= 50 ? 1.2 : 1));
        p.cash -= put;
        p.shares += put / this.market.stock;
      }
    }
  }

  /**
   * People who came from a world without money get schooling, work, pay and savings to match
   * their age (children with their parents' talent), and some households own their homes.
   */
  giveEconomy() {
    const today = this.clock.day;
    // Parents first, so children can take after them.
    const order = [...this.alive].sort((a, b) => a.birthDay - b.birthDay);
    for (const p of order) {
      const m = this.persons.get(this.reg.mother[p.id]), f = this.persons.get(this.reg.father[p.id]);
      if (m || f) {
        const ps = [m, f].filter(Boolean) as Person[];
        const mean = ps.reduce((a, q) => a + q.talent, 0) / ps.length;
        p.talent = Math.max(0.01, Math.min(0.99, 0.5 + (mean - 0.5) * 0.5 + (this.rng.next() - 0.5) * 0.5));
      }
      initPerson(this, p, p.ageYears(today));
    }
    for (const p of this.alive) {
      if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
      estimateIncome(this, p);
      // Work anniversaries spread over the year (not all on the day the world was upgraded).
      p.raiseDay = today - this.rng.int(YEAR_DAYS);
    }
    for (const hh of this.households.values()) {
      if (hh.regionId == null || !hh.members.size) continue;
      const adults = [...hh.members].map((id) => this.persons.get(id)!).filter((q) => q && (q.lifeStage === 'ADULT' || q.lifeStage === 'RETIRED'));
      if (!adults.length) continue;
      const age = Math.max(...adults.map((q) => q.ageYears(today)));
      // Older households more often own their homes; the oldest have paid them off.
      const own = age < 28 ? 0.1 : age < 40 ? 0.4 : age < 60 ? 0.65 : 0.78;
      if (!this.rng.chance(own)) continue;
      const b = budgetOf(this, hh);
      hh.price = b.rent * 12 * 17;
      const left = Math.max(0, 1 - (age - 30) / 30);
      hh.mortgage = hh.price * 0.8 * left;
      hh.tenure = hh.mortgage > 0 ? TENURE.MORTGAGE : TENURE.OWNED;
    }
  }

  /**
   * Saves from before everyone was an individual: people and the dead come across with their
   * families; the population counts of towns off the map become real people living there.
   */
  private loadLegacy(s: Record<string, any>) {
    const reg = this.reg;
    const people: any[] = s.persons ?? [];
    const dead: any[] = s.graveyard ?? [];
    const sexOf = new Map<number, 'M' | 'F'>();
    for (const x of people) sexOf.set(x.id, x.sex);
    for (const d of dead) sexOf.set(d.id, d.sex);
    const all = [
      ...people.map((x) => ({ id: x.id, sex: x.sex, birthDay: x.birthDay, first: x.first, last: x.last, parentIds: x.parentIds ?? [], bornIn: x.regionId, death: null as number | null })),
      ...dead.map((d) => {
        const [first, ...rest] = String(d.name).split(' ');
        return { id: d.id, sex: d.sex, birthDay: d.birthDay, first, last: rest.join(' '), parentIds: d.parentIds ?? [], bornIn: -1, death: d.deathDay as number | null };
      }),
    ].sort((a, b) => a.birthDay - b.birthDay);
    for (const x of all) {
      if (reg.known(x.id)) continue;
      const mother = x.parentIds.find((pid: number) => sexOf.get(pid) === 'F') ?? 0;
      const father = x.parentIds.find((pid: number) => sexOf.get(pid) === 'M') ?? 0;
      // Old worlds only ever began with people the player placed: anyone without parents was spawned.
      const spawned = !x.parentIds.length;
      reg.add({ id: x.id, sex: x.sex, birthDay: x.birthDay, first: x.first, last: x.last, mother, father, bornIn: x.bornIn, flags: spawned ? FLAG.SPAWNED : 0 });
      if (x.death != null) reg.died(x.id, x.death, -1);
    }
    reg.size = Math.max(reg.size, s.nextPersonId ?? 1);
    for (const x of people) if (x.partnerId) reg.setPartners(x.id, x.partnerId);
    for (const d of dead) if (d.partnerId && !reg.partner[d.id]) reg.partner[d.id] = d.partnerId;
    // Households and the living.
    const regionOfHH = new Map<number, number>();
    for (const x of people) if (x.householdId != null) regionOfHH.set(x.householdId, x.regionId);
    for (const h of s.households ?? []) {
      const hh = new Household(h.id);
      hh.homeId = h.homeId;
      hh.regionId = h.homeId != null || h.migrating ? regionOfHH.get(h.id) ?? null : null;
      hh.migrating = h.migrating;
      hh.targetRegion = h.targetRegion;
      this.households.set(hh.id, hh);
      if (hh.regionId != null) this.regions.getOrCreate(hh.regionId).occHomes++;
    }
    const today = this.clock.day;
    for (const x of people) {
      const p = new Person(x.id, x.sex, x.birthDay);
      Object.assign(p, {
        first: x.first, last: x.last, regionId: x.regionId, homeId: x.homeId, workId: x.workId, schoolId: x.schoolId,
        householdId: x.householdId, partnerId: x.partnerId, state: x.state, x: x.x, y: x.y, at: x.at,
        unemployedMonths: x.unemployedMonths ?? 0, homePressure: x.homePressure ?? 0, migrationTargetRegion: x.migrationTargetRegion,
      });
      const hh = p.householdId != null ? this.households.get(p.householdId) : undefined;
      p.housed = !!hh && hh.regionId != null;
      p.lifeStage = stageFor(p.ageYears(today));
      p.slot = this.alive.length;
      this.alive.push(p);
      this.persons.set(p.id, p);
      hh?.members.add(p.id);
    }
    // Population counts become people.
    for (const x of s.regions) {
      const cohort: number[] = x.cohort ?? [];
      if (!cohort.some((v) => v > 0)) continue;
      const r = this.regions.getOrCreate(x.id);
      const rng = Rng.fromHash(this.seed, r.id, 77);
      // Everyone in an old world came from the player's spawns: parentless people are founders.
      for (const p of placeFamilies(this, r, familiesFromCohort(cohort, rng), rng))
        if (!reg.mother[p.id] && !reg.father[p.id]) {
          reg.set(p.id, FLAG.SPAWNED, true);
          reg.spawned++;
        }
      r.state = 'AGGREGATE';
    }
  }

  /** Empty world. */
  reset(seed = CONFIG.seed) {
    this.lifeDay = -1;
    this.limit = null;
    for (const r of this.regions.active()) this.post({ type: 'regionDeactivated', id: r.id });
    this.seed = seed;
    this.rng = new Rng(seed);
    this.clock = Clock.at(new Date());
    this.clock.speed = CONFIG.speed.default;
    this.lastDay = this.clock.day;
    this.startDay = this.clock.day;
    this.skipLeft = this.skipTotal = 0;
    this.reg = new Registry();
    this.hookNews();
    this.news.clear();
    this.persons.clear();
    this.alive = [];
    this.awake = [];
    this.households.clear();
    this.buildings.clear();
    this.ghosts.clear();
    this.regions.clear();
    this.interCity = new InterCityGraph();
    this.router.setGraph(null);
    this.roleIdx = null;
    this.nextHouseholdId = 1;
    this.followId = null;
    this.favs.clear();
    this.flows.clear();
    this.yearBirths = this.yearDeaths = this.lastYearBirths = this.lastYearDeaths = 0;
    this.totalBirths = this.totalDeaths = 0;
    this.babyBoys.clear();
    this.babyGirls.clear();
    this.lastBabyBoys = [];
    this.lastBabyGirls = [];
    this.deathAgeRing.fill(0);
    this.deathAgeN = 0;
    this.worldHistory = [];
    this.chronicle = [];
    this.firsts.clear();
    this.records = { oldestEver: null, farthest: null };
    this.maxGen = 1;
    this.popMilestone = 0;
    this.singles = new Map();
    this.transit = [];
    this.pendingSpawns.clear();
    this.singlesStale = true;
    this.cen = { n: 0, stages: [0, 0, 0, 0, 0], ageSum: 0, adults: 0, employed: 0, migrating: 0, countries: 0, towns: 0, at: 0 };
    this.market = newMarket();
    this.businesses.clear();
    this.nextBizId = 1;
    this.bizIndex.clear();
    this.bizByBuilding.clear();
    this.govs.clear();
    this.econHistory = newEconHistory();
    this.lifeByIncome.fill(0);
    this.locals = new Map();
    this.dynCache = null;
  }

  /** A new empty world whose start region is pinned. */
  newWorld(center: [number, number], seed = CONFIG.seed) {
    this.reset(seed);
    this.held = false;
    this.loadHold = 0;
    this.started = true;
    // Nobody lives here yet, so nothing waits for the map: the clock starts now (the real date and
    // time) and streets and buildings fill in as they arrive.
    const speed = this.clock.speed, paused = this.clock.paused;
    this.clock = Clock.at(new Date());
    this.clock.speed = speed;
    this.clock.paused = paused;
    this.lastDay = this.clock.day;
    this.startDay = this.clock.day;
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
        // Taken in with the others that arrive before the next step, in one go.
        this.arrivals.push(m.payload);
        break;
      case 'regionFailed':
        this.regions.loadFailed(m.id, performance.now());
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
      case 'skip': {
        // Any span of calendar time, bounded only by the dates JavaScript can represent.
        if (!this.started) break;
        const n = (v: unknown) => Math.max(0, Math.round(+(v as number) || 0));
        const span = { years: Math.min(270000 - this.clock.year, n(m.years)), months: n(m.months), weeks: n(m.weeks), days: n(m.days), hours: n(m.hours) };
        const secs = this.clock.spanAhead(span);
        if (!(secs > 0) || !Number.isFinite(secs)) break;
        if (!this.isFast()) this.skipLabel = spanLabel(span);
        this.beginSkip(secs);
        break;
      }
      case 'summaryClosed':
        this.held = false;
        break;
      case 'waitForMap':
        if (this.started) this.loadHold = performance.now();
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
      case 'familyTree': {
        const t = this.familyTree(m.id);
        if (t) this.post(t);
        break;
      }
      case 'favorite':
        this.setFavorite(m.id, !!m.on);
        break;
      case 'debugMenu': {
        const menu = debugMenu(this, m.target, +m.id);
        if (menu) this.post(menu);
        break;
      }
      case 'debug': {
        const text = debugRun(this, m.target, +m.id, String(m.action), m.args ?? {});
        const ok = !text.startsWith('!');
        this.post({ type: 'debugDone', ok, text: ok ? text : text.slice(1), target: m.target, id: m.id, action: m.action });
        const menu = debugMenu(this, m.target, +m.id);
        if (menu) this.post(menu);
        const info = m.target === 'person' ? this.personInfo(+m.id) : m.target === 'building' ? this.buildingInfo(+m.id) : this.regionInfo(+m.id);
        if (info) this.post(info);
        this.postStats();
        break;
      }
      case 'favorites':
        this.postFavorites();
        break;
      case 'news': {
        const limit = Math.max(1, Math.min(1000, +m.limit || 300));
        const follow = m.follow != null && this.reg.known(+m.follow) ? +m.follow : null;
        if (follow != null) this.post({ type: 'news', follow, name: this.reg.name(follow), items: this.news.about(follow, limit), last: 0 });
        else {
          const after = +m.after || 0;
          // A cursor past the end: the world was cleared or loaded since; start over.
          const from = after > this.news.seq ? 0 : after;
          this.post({ type: 'news', follow: null, items: this.news.since(from, limit), last: this.news.seq, restart: from !== after });
        }
        break;
      }
      case 'searchPeople':
        this.post({ type: 'people', seq: m.seq, q: m.q, ...this.searchPeople(String(m.q ?? '')) });
        break;
      case 'worldStats':
        this.post(this.worldStats());
        break;
      case 'placeStats': {
        const kind = m.kind === 'country' || m.kind === 'group' ? m.kind : 'town';
        const s = this.placeStats(kind, +m.id, String(m.q ?? ''), +m.limit || 300, String(m.sort ?? 'age'), String(m.group ?? ''));
        if (s) this.post(s);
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
          console.error(e);
          this.post({ type: 'loaded', ok: false, reason: (e as Error).message });
        }
        break;
    }
  }
}
