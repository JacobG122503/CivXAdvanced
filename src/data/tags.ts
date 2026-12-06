/**
 * OpenStreetMap tags -> building roles and road properties.
 * OSM is the semantic brain: we never look at the satellite pixels.
 */
import { HIGHWAY_CLASSES, KIND, ROLE, SECTOR, WAY } from '../shared/types';

export type Tags = Record<string, string>;

const HOME_BUILDINGS = new Set([
  'house', 'residential', 'apartments', 'detached', 'semidetached_house', 'terrace', 'bungalow',
  'dormitory', 'farm', 'cabin', 'static_caravan', 'houseboat', 'semi', 'flats',
]);
const SINGLE_FAMILY = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'farm', 'cabin', 'static_caravan', 'houseboat', 'semi']);
const WORK_BUILDINGS = new Set([
  'commercial', 'office', 'retail', 'industrial', 'warehouse', 'supermarket', 'kiosk', 'hospital',
  'civic', 'government', 'public', 'fire_station', 'hotel', 'manufacture', 'factory', 'train_station',
  'transportation', 'college', 'university', 'kindergarten', 'church', 'mosque', 'temple', 'synagogue',
  'cathedral', 'chapel', 'shop', 'store', 'mall', 'bank', 'clinic', 'police', 'prison', 'barracks',
  'stadium', 'sports_hall', 'museum', 'library', 'data_center',
]);
const SCHOOL_BUILDINGS = new Set(['school']);
/** Structures nobody lives or works in. */
const IGNORE_BUILDINGS = new Set([
  'shed', 'garage', 'garages', 'roof', 'carport', 'hut', 'service',
  'transformer_tower', 'toilets', 'bunker', 'ruins', 'storage_tank',
  'container', 'tent', 'boathouse', 'kiosk_shelter', 'shelter', 'water_tower', 'bridge', 'parking',
  'bicycle_parking', 'construction', 'collapsed', 'gatehouse', 'pavilion', 'slurry_tank',
]);
/** Farm buildings: a few farm jobs each (the fields themselves aren't buildings). */
const FARM_BUILDINGS = new Set(['barn', 'cowshed', 'stable', 'farm_auxiliary', 'greenhouse', 'sty', 'silo', 'glasshouse', 'poultry_house']);
const SCHOOL_AMENITY = new Set(['school']);
const HIGHER_ED_AMENITY = new Set(['college', 'university', 'kindergarten', 'childcare']);
const UNI_AMENITY = new Set(['college', 'university']);
const STAFFED_AMENITY = new Set([
  'restaurant', 'cafe', 'bank', 'hospital', 'clinic', 'doctors', 'dentist', 'pharmacy', 'fast_food',
  'bar', 'pub', 'cinema', 'theatre', 'library', 'police', 'fire_station', 'post_office', 'townhall',
  'courthouse', 'marketplace', 'fuel', 'car_wash', 'veterinary', 'nursing_home', 'social_facility',
  'community_centre', 'arts_centre', 'nightclub', 'bureau_de_change', 'car_rental', 'ice_cream',
  'biergarten', 'food_court', 'place_of_worship', 'post_depot', 'prison', 'casino', 'driving_school',
  'events_venue', 'conference_centre', 'music_school', 'language_school',
]);
const LEISURE_AMENITY = new Set([
  'restaurant', 'cafe', 'bar', 'pub', 'cinema', 'theatre', 'fast_food', 'nightclub', 'library',
  'arts_centre', 'community_centre', 'ice_cream', 'biergarten', 'food_court', 'park', 'casino',
  'events_venue', 'marketplace',
]);
const LEISURE_TOURISM = new Set(['museum', 'gallery', 'attraction', 'zoo', 'theme_park', 'aquarium', 'viewpoint']);
const WORK_TOURISM = new Set(['hotel', 'hostel', 'museum', 'gallery', 'zoo', 'theme_park', 'aquarium', 'guest_house', 'motel']);

/** Roles implied by a feature's own amenity/shop/office/... tags (building or POI node). */
export function rolesFromPoiTags(t: Tags): number {
  let r = 0;
  if (t.shop || t.office || t.craft) r |= ROLE.WORK;
  if (t.shop && /^(mall|department_store|books|gift|toys|games|music|art|antiques)$/.test(t.shop)) r |= ROLE.LEISURE;
  const a = t.amenity;
  if (a) {
    if (SCHOOL_AMENITY.has(a)) r |= ROLE.SCHOOL | ROLE.WORK;
    if (HIGHER_ED_AMENITY.has(a)) r |= ROLE.WORK;
    if (STAFFED_AMENITY.has(a)) r |= ROLE.WORK;
    if (LEISURE_AMENITY.has(a)) r |= ROLE.LEISURE;
  }
  if (t.leisure) r |= ROLE.LEISURE;
  if (t.leisure && /^(sports_centre|fitness_centre|swimming_pool|stadium|bowling_alley|water_park|ice_rink)$/.test(t.leisure)) r |= ROLE.WORK;
  if (t.tourism) {
    if (LEISURE_TOURISM.has(t.tourism)) r |= ROLE.LEISURE;
    if (WORK_TOURISM.has(t.tourism)) r |= ROLE.WORK;
  }
  return r;
}

export interface BuildingContext {
  /** 'residential' | 'commercial' | 'retail' | 'industrial' | undefined */
  landuse?: string;
  inSchoolGrounds: boolean;
  /** Inside a university or college campus. */
  inCampus?: boolean;
  /** Sector of the POIs inside (the most specific one). */
  poiSector?: number;
  /** OR of the roles of POI nodes inside the footprint. */
  poiRoles: number;
  poiCount: number;
  /** Every POI inside is a business listing (Overture places), none a mapped shop or office. */
  poiListedOnly?: boolean;
  /** Official address points belonging to this building (0 if unknown). */
  addresses?: number;
}

export interface Classified {
  roles: number;
  kind: number;
  homeCap: number;
  jobCap: number;
  schoolCap: number;
  sector: number;
}

export function classifyBuilding(t: Tags, areaM2: number, ctx: BuildingContext): Classified {
  const b = t.building ?? 'yes';
  let roles = 0;
  if (HOME_BUILDINGS.has(b)) roles |= ROLE.HOME;
  if (WORK_BUILDINGS.has(b)) roles |= ROLE.WORK;
  if (SCHOOL_BUILDINGS.has(b)) roles |= ROLE.SCHOOL | ROLE.WORK;
  roles |= rolesFromPoiTags(t);
  roles |= ctx.poiRoles;

  const generic = b === 'yes' || b === 'true' || b === '1';
  // Footprints traced from imagery (Overture) include garages and sheds, so they need a bit more area.
  const traced = t.source === 'overture';
  const addresses = ctx.addresses ?? 0;
  // An address register entry means somebody lives (or works) there; small addressed buildings are homes.
  const residential = ctx.landuse === 'residential' || t['overture:residential'] === 'yes' || (addresses > 0 && areaM2 < 600);
  if (roles === 0 && generic) {
    if (ctx.inSchoolGrounds) roles = ROLE.SCHOOL | ROLE.WORK;
    else if (ctx.landuse === 'commercial' || ctx.landuse === 'retail' || ctx.landuse === 'industrial') roles = ROLE.WORK;
    else if (residential) roles = areaM2 >= (traced ? 45 : 30) ? ROLE.HOME : 0;
    else if (areaM2 >= (traced ? 60 : 40) && areaM2 < 600) roles = ROLE.HOME;
    else if (areaM2 >= 600) roles = ROLE.WORK;
  }
  // A business listing in a plain house-sized building: most are run from home (a salon, an
  // accountant), so it stays a home that also offers a few jobs.
  const zoned = ctx.landuse === 'commercial' || ctx.landuse === 'retail' || ctx.landuse === 'industrial';
  if (generic && ctx.poiListedOnly && !rolesFromPoiTags(t) && !(roles & ROLE.HOME) && !zoned && !ctx.inSchoolGrounds && areaM2 < 600) {
    if (areaM2 >= (residential ? (traced ? 45 : 30) : traced ? 60 : 40)) roles |= ROLE.HOME;
  }
  if (IGNORE_BUILDINGS.has(b) && ctx.poiRoles === 0 && !rolesFromPoiTags(t)) roles = 0;
  if (ctx.inSchoolGrounds && generic && !(roles & ROLE.HOME)) roles |= ROLE.SCHOOL | ROLE.WORK;
  // A barn or a big shed in a farmyard: a farm workplace.
  const farm = (FARM_BUILDINGS.has(b) || (generic && ctx.landuse === 'farmyard' && areaM2 >= 250)) && areaM2 >= 60;
  if (farm && !(roles & ROLE.HOME)) roles |= ROLE.WORK;
  // Campus buildings without a role of their own are the university's.
  const campus = !!ctx.inCampus && generic && !(roles & ROLE.HOME) && !(roles & ROLE.SCHOOL);
  if (campus) roles |= ROLE.WORK;

  const levels = clamp(parseFloat(t['building:levels'] ?? '') || (b === 'apartments' ? 4 : b === 'house' ? 2 : 1), 1, 60);
  const floor = areaM2 * levels;

  let homeCap = 0, jobCap = 0, schoolCap = 0;
  if (roles & ROLE.HOME) {
    if (SINGLE_FAMILY.has(b)) homeCap = 1;
    else if (generic && areaM2 < 250) homeCap = 1;
    else homeCap = Math.max(1, Math.round(floor / (b === 'dormitory' ? 30 : 95)));
    if (roles & ROLE.WORK) homeCap = Math.max(1, Math.round(homeCap * 0.7));
    // Each address (unit) on record is a household: for an untagged building that's the count; for a
    // tagged block of flats it's at least that.
    if (addresses > 0 && generic && !(roles & ROLE.WORK)) homeCap = addresses;
    else if (addresses > 1) homeCap = Math.max(homeCap, addresses);
  }
  const sector = campus ? SECTOR.UNIVERSITY : farm && !sectorFromTags(t) && !ctx.poiSector ? SECTOR.FARM : sectorOf(t, roles, ctx.landuse, ctx.poiSector ?? 0);
  if (roles & ROLE.WORK) {
    const fromArea = Math.round(floor / 35);
    // A shop on the ground floor of a house: a few staff per POI, not the whole floor area.
    jobCap = roles & ROLE.HOME ? Math.max(2, 3 * Math.max(1, ctx.poiCount)) : fromArea;
    // Farms are land, not floor space: a few hands per building.
    if (sector === SECTOR.FARM) jobCap = Math.round(areaM2 / 400);
    jobCap = clamp(jobCap, sector === SECTOR.FARM ? 1 : 2, 4000);
  }
  if (roles & ROLE.SCHOOL) schoolCap = clamp(Math.round(floor / 9), 40, 2500);

  return { roles, kind: kindOf(roles), homeCap, jobCap, schoolCap, sector };
}

// ---------- sectors ----------

const GROCERY_SHOPS = /^(supermarket|convenience|bakery|butcher|greengrocer|deli|seafood|grocery|farm|beverages|alcohol|cheese|dairy|frozen_food|health_food|pastry|confectionery|food|wholesale|general|chocolate|coffee|tea|spices|wine|water)$/;
const FOOD_AMENITY = /^(restaurant|cafe|fast_food|bar|pub|food_court|ice_cream|biergarten|nightclub)$/;
const HEALTH_AMENITY = /^(hospital|clinic|doctors|dentist|pharmacy|nursing_home|veterinary|social_facility|baby_hatch)$/;
const SCHOOL_AMENITY_ALL = /^(school|kindergarten|childcare|music_school|language_school|driving_school|prep_school)$/;
const GOV_AMENITY = /^(townhall|courthouse|police|fire_station|post_office|prison|post_depot|community_centre|ranger_station|customs)$/;
const CULTURE_AMENITY = /^(cinema|theatre|library|arts_centre|casino|place_of_worship|events_venue|conference_centre|planetarium|monastery)$/;
const TRANSPORT_AMENITY = /^(bus_station|ferry_terminal|taxi|car_rental|boat_rental|bicycle_rental)$/;

/** The sector a feature's own tags say it is in (0 = they don't say). */
export function sectorFromTags(t: Tags): number {
  const a = t.amenity, sh = t.shop, b = t.building;
  if (a) {
    if (UNI_AMENITY.has(a)) return SECTOR.UNIVERSITY;
    if (HEALTH_AMENITY.test(a)) return SECTOR.HEALTH;
    if (SCHOOL_AMENITY_ALL.test(a)) return SECTOR.SCHOOL;
    if (FOOD_AMENITY.test(a)) return SECTOR.FOOD;
    if (a === 'marketplace') return SECTOR.GROCERY;
    if (GOV_AMENITY.test(a)) return SECTOR.GOVERNMENT;
    if (CULTURE_AMENITY.test(a)) return SECTOR.CULTURE;
    if (TRANSPORT_AMENITY.test(a)) return SECTOR.TRANSPORT;
    if (a === 'bank' || a === 'bureau_de_change') return SECTOR.OFFICE;
    if (a === 'fuel' || a === 'car_wash') return SECTOR.RETAIL;
  }
  if (t.healthcare) return SECTOR.HEALTH;
  if (sh) return GROCERY_SHOPS.test(sh) ? SECTOR.GROCERY : SECTOR.RETAIL;
  if (t.office) return t.office === 'government' ? SECTOR.GOVERNMENT : t.office === 'educational_institution' ? SECTOR.SCHOOL : SECTOR.OFFICE;
  if (t.craft) return SECTOR.INDUSTRY;
  if (t.tourism) {
    if (/^(hotel|hostel|motel|guest_house|apartment|chalet|camp_site|alpine_hut)$/.test(t.tourism)) return SECTOR.HOTEL;
    if (/^(museum|gallery|zoo|theme_park|aquarium|attraction)$/.test(t.tourism)) return SECTOR.CULTURE;
  }
  if (t.leisure && /^(sports_centre|fitness_centre|swimming_pool|stadium|bowling_alley|water_park|ice_rink|golf_course|marina)$/.test(t.leisure)) return SECTOR.CULTURE;
  if (t.man_made === 'works' || t.industrial) return SECTOR.INDUSTRY;
  if (t.railway === 'station' || t.public_transport === 'station' || t.aeroway) return SECTOR.TRANSPORT;
  if (b) {
    if (b === 'university' || b === 'college') return SECTOR.UNIVERSITY;
    if (b === 'school' || b === 'kindergarten') return SECTOR.SCHOOL;
    if (b === 'hospital' || b === 'clinic') return SECTOR.HEALTH;
    if (b === 'supermarket') return SECTOR.GROCERY;
    if (b === 'retail' || b === 'shop' || b === 'store' || b === 'mall' || b === 'kiosk') return SECTOR.RETAIL;
    if (b === 'office' || b === 'commercial' || b === 'bank' || b === 'data_center') return SECTOR.OFFICE;
    if (b === 'industrial' || b === 'warehouse' || b === 'manufacture' || b === 'factory') return SECTOR.INDUSTRY;
    if (b === 'civic' || b === 'government' || b === 'public' || b === 'fire_station' || b === 'police' || b === 'prison' || b === 'barracks') return SECTOR.GOVERNMENT;
    if (b === 'hotel') return SECTOR.HOTEL;
    if (b === 'train_station' || b === 'transportation') return SECTOR.TRANSPORT;
    if (/^(church|mosque|temple|synagogue|cathedral|chapel|stadium|sports_hall|museum|library)$/.test(b)) return SECTOR.CULTURE;
    if (FARM_BUILDINGS.has(b)) return SECTOR.FARM;
  }
  return SECTOR.NONE;
}

/** A workplace's sector: its own tags, else the shops and offices inside, else the land around it. */
export function sectorOf(t: Tags, roles: number, landuse: string | undefined, poiSector: number): number {
  if (!(roles & ROLE.WORK)) return SECTOR.NONE;
  const own = sectorFromTags(t);
  if (own) return own;
  if (poiSector) return poiSector;
  if (roles & ROLE.SCHOOL) return SECTOR.SCHOOL;
  switch (landuse) {
    case 'retail': return SECTOR.RETAIL;
    case 'industrial': return SECTOR.INDUSTRY;
    case 'farmyard': case 'farmland': case 'orchard': case 'vineyard': case 'greenhouse_horticulture': return SECTOR.FARM;
    case 'education': return SECTOR.SCHOOL;
    case 'military': return SECTOR.GOVERNMENT;
    case 'railway': return SECTOR.TRANSPORT;
  }
  return SECTOR.OFFICE;
}

/** Removed by the user: not drawn, not used. */
export const KIND_REMOVED = 255;

/** Roles and capacities for a building the user has set to a type by hand. */
export function classifyAs(kind: number, areaM2: number): Classified {
  const none = { roles: 0, kind, homeCap: 0, jobCap: 0, schoolCap: 0, sector: 0 };
  switch (kind) {
    case KIND.HOME:
      return { ...none, roles: ROLE.HOME, homeCap: areaM2 < 250 ? 1 : Math.max(1, Math.round(areaM2 / 95)) };
    case KIND.WORK:
      return { ...none, roles: ROLE.WORK, jobCap: clamp(Math.round(areaM2 / 35), 2, 4000), sector: SECTOR.OFFICE };
    case KIND.SCHOOL: {
      const seats = clamp(Math.round(areaM2 / 9), 40, 2500);
      return { ...none, roles: ROLE.SCHOOL | ROLE.WORK, schoolCap: seats, jobCap: Math.max(5, Math.round(seats / 12)), sector: SECTOR.SCHOOL };
    }
    case KIND.LEISURE:
      return { ...none, roles: ROLE.LEISURE | ROLE.WORK, jobCap: clamp(Math.round(areaM2 / 60), 2, 400), sector: SECTOR.CULTURE };
    case KIND.PARK:
      return { ...none, roles: ROLE.LEISURE };
    default:
      return none;
  }
}

export function kindOf(roles: number): number {
  if (roles & ROLE.SCHOOL) return KIND.SCHOOL;
  // A flat above a shop is drawn as a home (people live there); it still offers jobs.
  if (roles & ROLE.HOME) return KIND.HOME;
  if (roles & ROLE.LEISURE && !(roles & ROLE.WORK)) return KIND.LEISURE;
  if (roles & ROLE.LEISURE) return KIND.LEISURE;
  if (roles & ROLE.WORK) return KIND.WORK;
  return KIND.OTHER;
}

// ---------- roads ----------

const CLASS_INDEX = new Map<string, number>(HIGHWAY_CLASSES.map((c, i) => [c, i]));
/** Default car speeds, km/h, by class index; 0 = no cars. */
const DEFAULT_KMH = [110, 60, 90, 50, 70, 40, 60, 40, 50, 35, 40, 30, 10, 15, 0, 0, 0, 0, 0, 30];

export function highwayClass(t: Tags): number {
  const c = CLASS_INDEX.get(t.highway ?? '');
  return c === undefined ? -1 : c;
}

export function parseMaxspeed(v: string | undefined): number {
  if (!v) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(mph)?/.exec(v.trim());
  if (!m) {
    if (/urban/.test(v)) return 50;
    if (/rural/.test(v)) return 80;
    if (/motorway/.test(v)) return 120;
    if (/walk|living_street/.test(v)) return 10;
    return 0;
  }
  const n = parseFloat(m[1]);
  return m[2] ? n * 1.609 : n;
}

/** Flags and car speed (m/s) of a highway way. */
export function roadProps(t: Tags, cls: number): { flags: number; speed: number } {
  let flags = 0;
  const kmhDefault = DEFAULT_KMH[cls] ?? 0;
  const noCar = t.motor_vehicle === 'no' || t.motorcar === 'no' || t.access === 'no' || t.vehicle === 'no';
  if (kmhDefault > 0 && !noCar && t.area !== 'yes') flags |= WAY.CAR;
  const noFoot = t.foot === 'no' || cls <= 1 || (t.access === 'no' && t.foot !== 'yes');
  if (!noFoot) flags |= WAY.FOOT;
  const ow = t.oneway;
  if (ow === 'yes' || ow === 'true' || ow === '1' || t.junction === 'roundabout' || t.junction === 'circular' || (cls <= 1 && ow !== 'no')) flags |= WAY.ONEWAY;
  if (ow === '-1' || ow === 'reverse') flags = (flags & ~WAY.ONEWAY) | WAY.ONEWAY_REV;
  const kmh = parseMaxspeed(t.maxspeed) || kmhDefault || 5;
  return { flags, speed: (kmh / 3.6) * 0.85 };
}

function clamp(v: number, a: number, b: number) {
  return v < a ? a : v > b ? b : v;
}
