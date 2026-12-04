/**
 * Every tunable in one place: start region, region grid, level-of-detail limits,
 * clock speeds, life-cycle rates and migration weights.
 */
export const CONFIG = {
  /** There is no default place: on a fresh start you choose where the world begins. */
  /** Camera zoom right after choosing the start. */
  startZoom: 15,

  /** Region grid cell size in degrees (one Overpass query per cell). ~4.4 km north-south. */
  regionSizeDeg: 0.04,
  /** Inter-city super-tile size in degrees (major roads + places, loaded wider and cheaper). */
  superTileDeg: 0.5,
  /** Load inter-city tiles within this many degrees of any populated region. */
  tileFrontierDeg: 0.2,

  /** At most this many regions hold individual people at once (pinned regions may exceed it). */
  maxActiveRegions: 4,
  /** Camera zoom at or above which the regions under the view become ACTIVE. */
  activateZoom: 14,
  /** An ACTIVE region nobody needs any more is demoted after this many real seconds. */
  demoteGraceSec: 6,

  overpassEndpoints: [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ],

  seed: 20260101,

  // ---------- clock ----------
  /** Calendar of a new world: sim time 0 is this year, Jan 1 00:00. */
  startYear: 2026,
  /** Sim seconds per fixed step. */
  stepSeconds: 60,
  /** Sim seconds per real second for each speed preset. */
  speeds: [1, 10, 60, 300, 1800, 3600, 21600, 86400, 604800, 2592000, 31536000, 157680000],
  defaultSpeedIndex: 3,
  /** Above this speed, movement stops being simulated: agents teleport to their goals. */
  movementSpeedLimit: 3600,
  /** Above this speed, dots are drawn at home (the daily cycle would only flicker). */
  homeOnlySpeed: 604800,

  // ---------- movement ----------
  walkSpeed: 1.4,
  /** Pathfinding time budget per sim-loop iteration, ms. */
  routeBudgetMs: 6,
  routeCacheSize: 40000,

  // ---------- life ----------
  life: {
    infantMax: 4,
    childMax: 11,
    studentMax: 17,
    adultMax: 64,
    /** Births per partnered woman (18-44) per year, before housing pressure. */
    fertility: 0.22,
    maxChildren: 5,
    pairChanceMonthly: 0.06,
    leaveHomeMonthly: 0.05,
    /** Search radii in metres. */
    jobRadius: 15000,
    schoolRadius: 8000,
    homeRadius: 6000,
    leisureRadius: 3000,
    /** Chance of a leisure outing on a given day. */
    leisureWeekday: 0.3,
    leisureWeekend: 0.55,
  },

  // ---------- migration ----------
  migration: {
    /** Yearly chance a young adult moves away even without pressure. */
    baseRateYearly: 0.006,
    /** Monthly chance an adult under pressure (homeless, long unemployed, stuck at home) leaves. */
    pushMonthly: 0.25,
    /** Gravity: weight falls by 1/e every this many km. */
    decayKm: 18,
    /** Only regions within this distance are considered. */
    radiusKm: 120,
    /** Weight of regions not reached by the inter-city network. */
    unconnectedFactor: 0.35,
  },

  /** Person-to-capacity ratios used to estimate regions whose detail was never loaded. */
  estimate: {
    personsPerHousehold: 2.4,
    jobsPerPerson: 0.45,
    seatsPerPerson: 0.16,
    placePopulation: { city: 100000, town: 15000, village: 1500, hamlet: 150 } as Record<string, number>,
  },
};

export type Config = typeof CONFIG;
