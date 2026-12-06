/**
 * A region: one grid cell of the world (~4.4 km north-south).
 * UNLOADED  - known to exist (maybe with an estimated capacity), nobody lives there, no data.
 * AGGREGATE - people live there, but its buildings and streets aren't loaded: they live on dormant.
 * ACTIVE    - buildings, streets and people loaded; everyone there moves about.
 */
import type { NameMix } from '../sim/names';
import type { Econ } from '../sim/economy';
import type { Gov } from '../sim/gov';
import type { BBox, RegionState, RoadData } from '../shared/types';

export interface YearStats {
  births: number;
  deaths: number;
  inMig: number;
  outMig: number;
}

export const emptyStats = (): YearStats => ({ births: 0, deaths: 0, inMig: 0, outMig: 0 });

/** Where a region's capacity estimate came from. */
export const EST = { NONE: 0, CITY: 1, PLACES: 2 } as const;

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
  /** Source of the estimate while capKnown is false. */
  est: number = EST.NONE;

  placeName = '';
  /** Local name pools, looked up on first use. */
  names?: NameMix;
  /** Town name and country (index into the gazetteer's codes), worked out on first use. */
  town?: string;
  /** The town name without accents or case: spellings that differ only so are one town. */
  townKey?: string;
  country?: number;
  /** State, province or other first-level division ('' if unknown), worked out on first use. */
  admin?: string;
  placePop = 0;
  placeLng: number;
  placeLat: number;

  // ACTIVE bookkeeping
  buildingIds: number[] = [];
  /** Buildings the last time it was loaded (0: never), to budget what is loaded at once. */
  bCount = 0;
  roads: RoadData | null = null;
  /** Households living here (in a building, or awaiting an address while not loaded). */
  occHomes = 0;
  /** Filled job slots in this region's buildings (ACTIVE). */
  occJobs = 0;

  // Census (refreshed about monthly, and for stats)
  residents = 0;
  adults = 0;
  employed = 0;

  /** Wage and price levels (worked out on first use). */
  econ?: Econ;
  /** Food costs here against normal (more when little is grown, sold or cooked nearby). */
  foodPrice = 1;
  /** Share of people nearby that local grocers and kitchens can feed, 0-1. */
  foodSupply = 1;
  /** Health care nearby against full, 0-1, and the resulting factor on death rates. */
  healthCare = 1;
  healthRisk = 1;
  /** Workers by sector living here (last count), with residents in the last slot. */
  sectorWorkers?: Float32Array;
  /** Workers wanted by sector, against the usual share (see economy.sectorNeed). */
  need?: Float32Array;

  /** Home prices and rents against the usual for a town this size (moves with demand). */
  priceIndex = 1;
  /** Homes built here since the world began (added to the real buildings when the town loads). */
  built = 0;
  /** The town's government (shared by every cell of the town). */
  gov?: Gov;

  stats: YearStats = emptyStats();
  lastYear: YearStats = emptyStats();
  /** Population at each year boundary, oldest first. */
  popHistory: number[] = [];
  /** Population at the last year boundary. */
  popLastYear = 0;
  everPopulated = false;
  /** Highest population milestone reported in the chronicle. */
  milestone = 0;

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
    return this.town || this.placeName || 'Countryside';
  }

  /** Homes still free (estimated while not loaded). */
  get vacancy() {
    return this.homeCap - this.occHomes;
  }
}
