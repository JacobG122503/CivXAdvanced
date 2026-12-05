/**
 * A region: one grid cell of the world.
 * UNLOADED  - known to exist (maybe with an estimated capacity), nobody there, no data.
 * AGGREGATE - population tracked as cohort counts only; detail not in memory.
 * ACTIVE    - buildings, streets and individual people loaded and simulated.
 */
import type { NameMix } from '../sim/names';
import type { BBox, RegionState, RoadData } from '../shared/types';
import { COHORT_SIZE } from '../sim/aggregate';

export interface YearStats {
  births: number;
  deaths: number;
  inMig: number;
  outMig: number;
}

export const emptyStats = (): YearStats => ({ births: 0, deaths: 0, inMig: 0, outMig: 0 });

export class Region {
  state: RegionState = 'UNLOADED';
  pinned = false;
  loading = false;
  /** Detail (buildings + roads) is in memory. */
  detail = false;
  /** Real time (ms) this region was last wanted ACTIVE. */
  lastWanted = 0;

  homeCap = 0;
  jobCap = 0;
  schoolCap = 0;
  /** Capacities measured from real buildings rather than estimated from places. */
  capKnown = false;

  placeName = '';
  /** Local name pools, looked up on first use. */
  names?: NameMix;
  placePop = 0;
  placeLng: number;
  placeLat: number;

  /** Aggregate population: [sex * 21 + 5-year age bin]. Empty while ACTIVE. */
  cohort = new Int32Array(COHORT_SIZE);
  /** Aggregate household count. */
  households = 0;

  // ACTIVE bookkeeping
  buildingIds: number[] = [];
  roads: RoadData | null = null;
  /** Households living in this region's homes (ACTIVE). */
  occHomes = 0;
  /** Filled job slots in this region (ACTIVE). */
  occJobs = 0;
  /** Individuals whose home region this is (refreshed by stats). */
  residents = 0;

  stats: YearStats = emptyStats();
  lastYear: YearStats = emptyStats();
  /** Population at each year boundary, oldest first. */
  popHistory: number[] = [];
  /** Population at the last year boundary. */
  popLastYear = 0;
  everPopulated = false;

  /** Cached nearest inter-city node and the graph version it belongs to. */
  hub = -1;
  hubVersion = -1;

  constructor(public id: number, public bbox: BBox) {
    this.placeLng = (bbox[0] + bbox[2]) / 2;
    this.placeLat = (bbox[1] + bbox[3]) / 2;
  }

  get center(): [number, number] {
    return [(this.bbox[0] + this.bbox[2]) / 2, (this.bbox[1] + this.bbox[3]) / 2];
  }

  get label() {
    return this.placeName || `Region ${this.id}`;
  }
}
