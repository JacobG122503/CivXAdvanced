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
  /** Waiting for the start regions to load. */
  holding: boolean;
  /** A new or resumed world waiting for its first regions. */
  starting: boolean;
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
  activeRegions: number;
  aggregateRegions: number;
  knownRegions: number;
  routeQueue: number;
  cacheHit: number;
  graphNodes: number;
  interCityEdges: number;
  tiles: number;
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
}

export interface PersonRef {
  id: number;
  name: string;
  age?: number;
  alive: boolean;
  note?: string;
}

export interface PersonInfo {
  type: 'personInfo';
  id: number;
  alive: boolean;
  name: string;
  sex: 'M' | 'F';
  age: number;
  born: string;
  died?: string;
  stage?: string;
  state?: string;
  region?: { id: number; label: string };
  home?: { id: number; label: string };
  work?: { id: number; label: string };
  school?: { id: number; label: string };
  destination?: string;
  eta?: string;
  household: PersonRef[];
  partner: PersonRef | null;
  parents: PersonRef[];
  children: PersonRef[];
  siblings: PersonRef[];
  grandparents: PersonRef[];
  path: Float64Array | null;
  pos: [number, number] | null;
}

export interface RegionInfo {
  type: 'regionInfo';
  id: number;
  label: string;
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
  moved: number;
  deathAge: number;
  oldestDeath: { name: string; age: number } | null;
  oldest: { name: string; age: number } | null;
  mostKids: { name: string; count: number } | null;
  biggest: { name: string; size: number } | null;
  boys: { name: string; count: number }[];
  girls: { name: string; count: number }[];
  surnames: { name: string; count: number }[];
  towns: { name: string; before: number; after: number }[];
  flows: { from: string; to: string; count: number }[];
}

export type AnyMsg = { type: string; [k: string]: any };
