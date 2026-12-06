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

  /** Camera zoom at or above which every region under the view becomes ACTIVE (even empty ones). */
  activateZoom: 14,
  /** Camera zoom at or above which every town with people under the view becomes ACTIVE. */
  peopleZoom: 8,
  /**
   * About how many buildings may be loaded at once (memory): when the view holds more, the towns
   * nearest its middle come first.
   */
  activeBuildings: 700000,
  /**
   * Background downloads into the cache: every town where people live, neighbours, the view at mid
   * zoom, and nearby towns, nearest the view first.
   */
  prefetch: { max: 600, townKm: 25, minTownPop: 300 },
  /** An ACTIVE region nobody needs any more is demoted after this many real seconds. */
  demoteGraceSec: 6,

  /** Public Overpass servers, asked in this order (a slow one gets company after a few seconds). */
  overpassEndpoints: [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ],

  seed: 20260101,

  // ---------- clock ----------
  /** A new world starts at the real local time it is created. This year is only for old saves. */
  startYear: 2026,
  /** Sim seconds per fixed step. */
  stepSeconds: 60,
  /** Sim seconds per real second: typed into the top bar. */
  speed: { default: 1, min: 0.001, max: Infinity },
  /** Year skips run on day steps with everyone at home, in slices of this much CPU, ms. */
  skipBudgetMs: 120,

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
    /**
     * Births per partnered woman (18-44) per year, before housing pressure. About 0.16 grows a world
     * by under 1% a year, like the real one today (0.22 doubled it every 37 years); break-ups and
     * divorces take some couples out of the running, hence a touch above 0.15.
     */
    fertility: 0.16,
    maxChildren: 5,
    pairChanceMonthly: 0.06,
    /** Yearly chance a couple living together marries: first year, years 1-5, later. */
    marry: [0.08, 0.2, 0.06],
    /** Yearly chance a marriage ends in divorce: first 10 years, after (about a third end so). */
    divorce: [0.018, 0.008],
    /** Yearly chance an unmarried couple splits up: living together, living apart. */
    breakUp: [0.07, 0.15],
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
    /** Monthly chance a homeless adult leaves town. */
    pushMonthly: 0.25,
    /** Monthly chance an adult long out of work (or stuck at their parents') leaves: about 30% a year. */
    jobPushMonthly: 0.03,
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
