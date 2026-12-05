/** Message shapes between the main thread and the sim worker. */
import type { BBox } from './types';

export interface SnapshotMsg {
  type: 'snapshot';
  t: number;
  n: number;
  pos: Float64Array;
  /** stage index | state index << 3 */
  meta: Uint8Array;
  ids: Int32Array;
}

/** Sent ~10 times a second: the date line and time controls. */
export interface ClockMsg {
  type: 'clock';
  date: string;
  year: number;
  /** Sim seconds per real second. */
  speed: number;
  paused: boolean;
  /** A year skip in progress. */
  skip: { done: number; years: number } | null;
  lagging: boolean;
}

export interface StatsMsg {
  type: 'stats';
  year: number;
  activePop: number;
  worldPop: number;
  migrating: number;
  births: number;
  deaths: number;
  lastBirths: number;
  lastDeaths: number;
  employment: number;
  avgAge: number;
  households: number;
  everLived: number;
  generations: number;
  countries: number;
  towns: number;
  favorites: number;
  stages: number[];
  history: { year: number; pop: number }[];
}

export interface RegionsMsg {
  type: 'regions';
  n: number;
  ids: Int32Array;
  lng: Float64Array;
  lat: Float64Array;
  pop: Float32Array;
  state: Uint8Array;
  growth: Float32Array;
  labels: string[];
  active: { id: number; bbox: BBox; pinned: boolean; loading: boolean }[];
  flows: { from: [number, number]; to: [number, number]; count: number }[];
  /** One entry per town (all its grid cells together); id is the cell at its centre. */
  towns: { n: number; ids: Int32Array; lng: Float64Array; lat: Float64Array; pop: Float32Array; names: string[] };
}

export interface PersonRef {
  id: number;
  name: string;
  age?: number;
  alive: boolean;
  sex?: 'M' | 'F';
  /** Spawned by the player. */
  spawned?: boolean;
  fav?: boolean;
  note?: string;
}

/** A stretch of someone's day: minutes from midnight. */
export interface DaySegment {
  from: number;
  to: number;
  state: string;
  label?: string;
}

export interface StoryLine {
  date: string;
  text: string;
  refs?: PersonRef[];
}

export interface PersonInfo {
  type: 'personInfo';
  id: number;
  alive: boolean;
  name: string;
  sex: 'M' | 'F';
  age: number;
  ageDays: number;
  born: string;
  bornIn: string;
  died?: string;
  diedIn?: string;
  birthdayIn?: number;
  gen: number;
  spawned: boolean;
  custom: boolean;
  favorite: boolean;
  stage?: string;
  state?: string;
  /** What they're doing, in words. */
  doing?: string;
  /** What they do next, and when. */
  next?: { text: string; at: string; inMin: number } | null;
  /** Today's routine. */
  day?: DaySegment[];
  nowMin?: number;
  /** "Town, Country". */
  where?: string;
  region?: { id: number; label: string };
  home?: { id: number; label: string; pos?: [number, number] };
  homeless?: boolean;
  work?: { id: number; label: string; pos?: [number, number] };
  school?: { id: number; label: string; pos?: [number, number] };
  destination?: string;
  eta?: string;
  /** "Since 2031 · moved here for work". */
  settled?: (string | PersonRef)[];
  /** What they live on: "Wage", "Pension", "Partner's wage", ... */
  income?: string;
  household: PersonRef[];
  partner: PersonRef | null;
  partnerSince?: string;
  married?: boolean;
  marriedSince?: string;
  /** Former partners and spouses (living or not). */
  exes?: PersonRef[];
  /** The family name they were born with, when it differs. */
  birthName?: string;
  latePartner?: PersonRef | null;
  parents: PersonRef[];
  children: PersonRef[];
  siblings: PersonRef[];
  grandparents: PersonRef[];
  counts: { kids: number; grandkids: number; desc: number; livingDesc: number; siblings: number; moves: number; towns: number; ancestors: number; founders: number; yearsHere: number };
  story: StoryLine[];
  path: Float64Array | null;
  /** Where they are (or, off the map, where their routine has them). */
  pos: [number, number] | null;
  /** Visible on the map right now. */
  awake: boolean;
}

export interface TreeNode {
  id: number;
  first: string;
  last: string;
  sex: 'M' | 'F';
  born: number;
  died: number | null;
  age: number;
  spawned: boolean;
  fav: boolean;
  gen: number;
  mother: number;
  father: number;
  partner: number;
  kids: number[];
}

export interface FamilyTreeMsg {
  type: 'familyTree';
  root: number;
  nodes: TreeNode[];
}

export interface FavoriteEntry extends PersonRef {
  doing: string;
  where: string;
  pos: [number, number] | null;
}

export interface FavoritesMsg {
  type: 'favorites';
  list: FavoriteEntry[];
}

export interface PeopleMsg {
  type: 'people';
  seq: number;
  q: string;
  total: number;
  list: FavoriteEntry[];
}

export interface ChronicleLine {
  date: string;
  parts: (string | PersonRef)[];
  fav: boolean;
  big: boolean;
}

export interface WorldStatsMsg {
  type: 'worldStats';
  date: string;
  years: number;
  living: number;
  ever: number;
  births: number;
  deaths: number;
  spawned: number;
  households: number;
  avgHousehold: number;
  couples: number;
  married: number;
  divorced: number;
  alone: number;
  favorites: number;
  singles: number;
  avgAge: number;
  lifeExp: number;
  employment: number;
  unemployed: number;
  students: number;
  retired: number;
  homeless: number;
  stages: number[];
  gens: { gen: number; count: number }[];
  maxGen: number;
  countries: { name: string; count: number; id: number }[];
  nCountries: number;
  towns: { name: string; country: string; count: number; id: number }[];
  nTowns: number;
  records: { label: string; ref?: PersonRef; value: string }[];
  surnames: { name: string; count: number }[];
  boys: { name: string; count: number }[];
  girls: { name: string; count: number }[];
  pyramid: number[];
  history: { year: number; pop: number }[];
  chronicle: ChronicleLine[];
  favs: FavSummary;
}

/** Everyone the player has favourited, at a glance. */
export interface FavSummary {
  alive: number;
  dead: number;
  kids: number;
  descendants: number;
  livingDescendants: number;
  avgAge: number;
  couples: number;
  towns: { name: string; country: string; count: number; id: number }[];
  countries: number;
  list: FavoriteEntry[];
  news: ChronicleLine[];
}

/** One row of a place's people list. */
export interface PlacePerson extends PersonRef {
  role: string;
  years: number;
}

/** A town (every region sharing its name in one country) or a whole country. */
export interface PlaceStatsMsg {
  type: 'placeStats';
  kind: 'town' | 'country' | 'group';
  id: number;
  /** For a group: its filter, e.g. "gen:3|town:812". */
  group?: string;
  /** registry: the group includes the dead (fewer stats, ages are at death). */
  mode: 'living' | 'registry';
  name: string;
  country: string;
  countryId: number;
  date: string;
  regions: number;
  pos: [number, number] | null;
  living: number;
  alive?: number;
  dead?: number;
  households: number;
  avgHousehold: number;
  couples: number;
  singles: number;
  alone: number;
  avgAge: number;
  employment: number;
  unemployed: number;
  students: number;
  retired: number;
  homeless: number;
  spawned: number;
  bornHere: number;
  homes: { cap: number; used: number };
  jobs: { cap: number; used: number };
  year: { births: number; deaths: number; inMig: number; outMig: number };
  lastYear: { births: number; deaths: number; inMig: number; outMig: number };
  stages: number[];
  pyramid: number[];
  gens: { gen: number; count: number }[];
  history: { year: number; pop: number }[];
  surnames: { name: string; count: number }[];
  families: { lead: PersonRef; size: number; members: PersonRef[] }[];
  people: PlacePerson[];
  peopleTotal: number;
  cameFrom: { name: string; count: number; id: number }[];
  leftFor: { name: string; count: number; id: number }[];
  towns: { name: string; count: number; id: number; country?: string }[];
  countries?: { name: string; count: number; id: number }[];
  records: { label: string; ref?: PersonRef; value: string }[];
  favorites: PersonRef[];
}

export interface RegionInfo {
  type: 'regionInfo';
  id: number;
  label: string;
  country: string;
  state: string;
  pinned: boolean;
  loading: boolean;
  bbox: BBox;
  pop: number;
  households: number;
  homeCap: number;
  jobCap: number;
  schoolCap: number;
  capKnown: boolean;
  occHomes: number;
  occJobs: number;
  stats: { births: number; deaths: number; inMig: number; outMig: number };
  lastYear: { births: number; deaths: number; inMig: number; outMig: number };
  pyramid: number[];
  history: number[];
  inflows: { label: string; count: number }[];
  outflows: { label: string; count: number }[];
  surnames: { name: string; count: number }[];
}

export interface BuildingInfo {
  type: 'buildingInfo';
  id: number;
  name?: string;
  kind: number;
  roles: string[];
  area: number;
  homeCap: number;
  households: number;
  reserved: number;
  residents: PersonRef[];
  workerRefs: PersonRef[];
  jobCap: number;
  workers: number;
  schoolCap: number;
  students: number;
  region: string;
  pos: [number, number];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** The report at the end of a year skip; pairs are [before, after]. */
export interface SkipSummaryMsg {
  type: 'skipSummary';
  from: string;
  to: string;
  years: number;
  world: [number, number];
  individuals: [number, number];
  households: [number, number];
  avgAge: [number, number];
  employment: [number, number];
  stages: [number[], number[]];
  births: number;
  deaths: number;
  couples: number;
  weddings: number;
  divorces: number;
  breakUps: number;
  moved: number;
  deathAge: number;
  oldestDeath: { id: number; name: string; age: number } | null;
  oldest: { id: number; name: string; age: number } | null;
  mostKids: { id: number; name: string; count: number } | null;
  biggest: { id: number; name: string; size: number } | null;
  boys: { name: string; count: number }[];
  girls: { name: string; count: number }[];
  surnames: { name: string; count: number }[];
  /** id: a region of the town (-1 when unknown). */
  towns: { name: string; id: number; before: number; after: number }[];
  flows: { from: string; to: string; fromId: number; toId: number; count: number }[];
  favs: SkipFavs | null;
}

/** A town name that opens the town's view. */
export interface TownRef {
  town: string;
  id: number;
}

/** What happened to the player's favourites during a skip. */
export interface SkipFavs {
  alive: [number, number];
  died: number;
  couples: number;
  weddings: number;
  splits: number;
  kids: number;
  grandkids: number;
  later: number;
  moved: number;
  towns: number;
  list: {
    who: PersonRef;
    /** Each fact is text with people and towns woven in. */
    facts: (string | PersonRef | TownRef)[][];
    where: TownRef | null;
    doing: string;
  }[];
}

export type AnyMsg = { type: string; [k: string]: any };
