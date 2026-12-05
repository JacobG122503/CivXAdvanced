/** Data shapes shared by the loader worker, the sim worker and the main thread. */

/** [west, south, east, north] in degrees. */
export type BBox = [number, number, number, number];

/** Building roles, as a bitmask: a restaurant is WORK | LEISURE. */
export const ROLE = { HOME: 1, WORK: 2, SCHOOL: 4, LEISURE: 8 } as const;

/** Display category of a building (one per building, for colouring). */
export const KIND = { OTHER: 0, HOME: 1, WORK: 2, SCHOOL: 3, LEISURE: 4, PARK: 5 } as const;
export const KIND_NAMES = ['Other', 'Home', 'Workplace', 'School', 'Leisure', 'Park'];

/**
 * What a workplace does (one per building), from its OSM tags: it sets the jobs people do there,
 * and a town's food supply and health care come from the people working in each.
 */
export const SECTOR = {
  NONE: 0, FARM: 1, GROCERY: 2, FOOD: 3, RETAIL: 4, OFFICE: 5, INDUSTRY: 6, HEALTH: 7, SCHOOL: 8,
  UNIVERSITY: 9, GOVERNMENT: 10, HOTEL: 11, TRANSPORT: 12, CULTURE: 13,
} as const;
export const SECTOR_NAMES = [
  'Other', 'Farming', 'Groceries', 'Restaurants', 'Shops', 'Offices', 'Industry & trades', 'Health care', 'Schools',
  'Universities', 'Government', 'Hotels', 'Transport', 'Culture & sport',
];
export const N_SECTORS = SECTOR_NAMES.length;

/** Highway classes kept for routing, in index order. */
export const HIGHWAY_CLASSES = [
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
  'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified', 'residential',
  'living_street', 'service', 'pedestrian', 'footway', 'path', 'cycleway', 'steps', 'road',
] as const;

/** Road way flags. */
export const WAY = { ONEWAY: 1, ONEWAY_REV: 2, CAR: 4, FOOT: 8 } as const;

/** Road ways of one region or super-tile, flat and transferable. */
export interface RoadData {
  wayCount: number;
  wayIds: Float64Array;
  wayClass: Uint8Array;
  wayFlags: Uint8Array;
  /** Car speed in m/s. */
  waySpeed: Float32Array;
  /** wayCount + 1 offsets into wayNodes. */
  wayNodeStart: Uint32Array;
  /** OSM node ids. */
  wayNodes: Float64Array;
  nodeIds: Float64Array;
  nodeLng: Float64Array;
  nodeLat: Float64Array;
}

/** What the simulation needs to know about a region's buildings. */
export interface SimBuildings {
  count: number;
  ids: Float64Array;
  cx: Float64Array;
  cy: Float64Array;
  area: Float32Array;
  roles: Uint8Array;
  kind: Uint8Array;
  homeCap: Uint16Array;
  jobCap: Uint16Array;
  schoolCap: Uint16Array;
  /** SECTOR of each workplace. */
  sector: Uint8Array;
  /** Sparse: building index -> name, for named buildings only. */
  names: Record<number, string>;
}

export interface RegionSimPayload {
  regionId: number;
  bbox: BBox;
  buildings: SimBuildings;
  roads: RoadData;
}

export interface RegionRenderPayload {
  regionId: number;
  bbox: BBox;
  bCount: number;
  bIds: Float64Array;
  /** bCount + 1 vertex offsets into bCoords (each vertex is 2 numbers). */
  bStart: Uint32Array;
  bCoords: Float64Array;
  bKind: Uint8Array;
  roadCount: number;
  roadStart: Uint32Array;
  roadCoords: Float64Array;
  roadClass: Uint8Array;
  // A world built from scratch: heights (m), colours (RGBA) and building sites; street colours; fields.
  bHeight?: Float32Array;
  bColor?: Uint8Array;
  bSite?: Uint8Array;
  roadColor?: Uint8Array;
  gCount?: number;
  gStart?: Uint32Array;
  gCoords?: Float64Array;
  gColor?: Uint8Array;
}

export interface Places {
  count: number;
  lng: Float64Array;
  lat: Float64Array;
  pop: Float64Array;
  type: string[];
  names: string[];
}

export interface TilePayload {
  tileId: number;
  bbox: BBox;
  roads: RoadData;
  places: Places;
}

export interface TileRenderPayload {
  tileId: number;
  count: number;
  start: Uint32Array;
  coords: Float64Array;
  cls: Uint8Array;
}

export type LifeStage = 'INFANT' | 'CHILD' | 'STUDENT' | 'ADULT' | 'RETIRED';
export const STAGES: LifeStage[] = ['INFANT', 'CHILD', 'STUDENT', 'ADULT', 'RETIRED'];

export type ActivityState =
  | 'AT_HOME' | 'COMMUTING' | 'AT_WORK' | 'AT_SCHOOL' | 'AT_LEISURE'
  | 'SLEEPING' | 'MIGRATING' | 'DEAD';
export const STATES: ActivityState[] = [
  'AT_HOME', 'COMMUTING', 'AT_WORK', 'AT_SCHOOL', 'AT_LEISURE', 'SLEEPING', 'MIGRATING', 'DEAD',
];

export type RegionState = 'UNLOADED' | 'AGGREGATE' | 'ACTIVE';
export const REGION_STATES: RegionState[] = ['UNLOADED', 'AGGREGATE', 'ACTIVE'];
