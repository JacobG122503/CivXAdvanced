/**
 * A whole region from Overture Maps' tile archives, in the shape parseRegion reads (OSM-style
 * elements) — the fast path: a region is a few dozen tiles from a CDN, a second or so, where the
 * public Overpass servers take ten seconds to minutes (or refuse).
 *  - streets: the transportation theme (OSM's streets, split at every junction). Junctions keep
 *    their OSM node ids, so they join the major-road network and towns loaded from Overpass;
 *  - buildings: every footprint (OSM's keep their way ids), and official address points;
 *  - shops, offices and services: the places theme;
 *  - land use, school grounds, campuses and parks: the base theme (OSM's areas, with their tags).
 */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { BBox } from '../shared/types';
import { fetchTile, idOf, openArchive, osmIdOf, overtureRegion, ringArea, type AddressPoint, type ExtraBuilding } from './overture';
import type { OsmElement, OsmNode, OsmWay } from './parse';
import type { Tags } from './tags';

const EXT = 4096;
/** Roads are kept if they come this close (degrees) to the region. */
const MARGIN = 0.005;

export interface OvertureMap {
  elements: OsmElement[];
  buildings: ExtraBuilding[];
  addresses: AddressPoint[];
}

const tileX = (z: number, lon: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (z: number, lat: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
function cells(z: number, b: BBox) {
  const out: [number, number][] = [];
  for (let x = tileX(z, b[0]); x <= tileX(z, b[2]); x++) for (let y = tileY(z, b[3]); y <= tileY(z, b[1]); y++) out.push([x, y]);
  return out;
}

const json = (v: unknown) => {
  if (typeof v !== 'string') return undefined;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
};

export async function overtureMap(bbox: BBox, progress: (done: number, total: number) => void): Promise<OvertureMap> {
  const [tr, pl, base] = await Promise.all([openArchive('transportation'), openArchive('places'), openArchive('base')]);
  const c14 = cells(14, bbox), c13 = cells(13, bbox);
  let done = 0, total = c14.length * 2 + c13.length;
  let bDone = 0, bTotal = 0;
  const tick = () => progress(done + bDone, total + bTotal);
  const step = <T>(p: Promise<T>) => p.then((v) => (done++, tick(), v));

  const nodes = new Map<number, [number, number]>();
  const ways: OsmWay[] = [];
  const pois: OsmNode[] = [];
  const near = (lon: number, lat: number) =>
    lon >= bbox[0] - MARGIN && lon <= bbox[2] + MARGIN && lat >= bbox[1] - MARGIN && lat <= bbox[3] + MARGIN;

  const roads = Promise.all(c14.map(([x, y]) => step(fetchTile(tr.tiles, 14, x, y)).then((buf) => buf && roadsOf(buf, x, y, nodes, ways, near))));
  const seenPlace = new Set<string>();
  const places = Promise.all(
    c14.map(([x, y]) =>
      step(fetchTile(pl.tiles, 14, x, y)).then((buf) => {
        if (!buf) return;
        const layer = new VectorTile(new PbfReader(new Uint8Array(buf))).layers.place;
        for (let i = 0; layer && i < layer.length; i++) {
          const f = layer.feature(i);
          const p = f.properties as Record<string, unknown>;
          const gid = String(p.id ?? '');
          if (!gid || seenPlace.has(gid)) continue;
          const g = f.toGeoJSON(x, y, 14).geometry;
          if (g.type !== 'Point') continue;
          const [lon, lat] = g.coordinates;
          if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) continue;
          seenPlace.add(gid);
          const t = placeTags(p);
          if (!t) continue;
          pois.push({ type: 'node', id: idOf(gid), lon, lat, tags: t });
        }
      }),
    ),
  );
  // Areas cut by tile edges: land use keeps every piece (it's only looked up); school grounds,
  // campuses and parks keep their largest (each is one place).
  const areas = new Map<string, { area: number; ring: number[]; tags: Tags; id: number }>();
  const pieces: { ring: number[]; tags: Tags }[] = [];
  const land = Promise.all(
    c13.map(([x, y]) =>
      step(fetchTile(base.tiles, 13, x, y)).then((buf) => {
        if (!buf) return;
        const layer = new VectorTile(new PbfReader(new Uint8Array(buf))).layers.land_use;
        for (let i = 0; layer && i < layer.length; i++) {
          const f = layer.feature(i);
          const p = f.properties as Record<string, unknown>;
          const t = areaTags(p);
          if (!t) continue;
          const g = f.toGeoJSON(x, y, 13).geometry;
          const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
          const way = osmIdOf(p.sources, 'w');
          const gid = String(p.id ?? `${x}/${y}/${i}`);
          for (const poly of polys) {
            const outer = poly[0];
            if (!outer || outer.length < 4) continue;
            let inside = false;
            const ring: number[] = [];
            for (const [lon, lat] of outer) {
              ring.push(lon, lat);
              if (near(lon, lat)) inside = true;
            }
            if (!inside && !(outer[0][0] < bbox[0] && outer[0][1] < bbox[1])) {
              // A big area around the whole region has no corner near it: test its bounds.
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              for (const [lon, lat] of outer) {
                if (lon < minX) minX = lon;
                if (lon > maxX) maxX = lon;
                if (lat < minY) minY = lat;
                if (lat > maxY) maxY = lat;
              }
              if (maxX < bbox[0] || minX > bbox[2] || maxY < bbox[1] || minY > bbox[3]) continue;
            }
            if (t.landuse) {
              pieces.push({ ring, tags: t });
              continue;
            }
            const area = ringArea(ring);
            const prev = areas.get(gid);
            if (!prev || area > prev.area) areas.set(gid, { area, ring, tags: t, id: way ?? idOf(gid) });
          }
        }
      }),
    ),
  );
  const blds = overtureRegion(bbox, (d, t) => {
    bDone = d;
    bTotal = t;
    tick();
  }, true);
  const [, , , b] = await Promise.all([roads, places, land, blds]);

  const elements: OsmElement[] = [];
  for (const [id, [lon, lat]] of nodes) elements.push({ type: 'node', id, lon, lat });
  // Area corners and land-use pieces get ids below every id hashed from a GUID (|id| < 2^52 + 2^21).
  let next = -(2 ** 53) + 1;
  for (const n of pois) elements.push(n);
  for (const w of ways) elements.push(w);
  const ring = (coords: number[], id: number, tags: Tags) => {
    const ids: number[] = [];
    // The last corner repeats the first.
    for (let i = 0; i < coords.length - 2; i += 2) {
      const k = next++;
      elements.push({ type: 'node', id: k, lon: coords[i], lat: coords[i + 1] });
      ids.push(k);
    }
    ids.push(ids[0]);
    elements.push({ type: 'way', id, nodes: ids, tags });
  };
  for (const a of areas.values()) ring(a.ring, a.id, a.tags);
  for (const pc of pieces) ring(pc.ring, next++, pc.tags);
  return { elements, buildings: b.buildings, addresses: b.addresses };
}

// ---------- streets ----------

const lonOf = (gx: number, z: number) => (gx / (EXT * 2 ** z)) * 360 - 180;
const latOf = (gy: number, z: number) => {
  const n = Math.PI * (1 - (2 * gy) / (EXT * 2 ** z));
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
};

/**
 * One tile's streets, cut to the tile's own square (tiles carry a margin of their neighbours'):
 *  - a junction is an Overture connector; it keeps its OSM node id when it has one;
 *  - a bend is the street's own (its id from the street and its position, the same in every tile);
 *  - where a street leaves the tile, the cut gets an id from the street, the tile edge and the order
 *    of the cuts along that edge, which the neighbouring tile works out the same.
 */
function roadsOf(
  buf: ArrayBuffer, tx: number, ty: number, nodes: Map<number, [number, number]>, ways: OsmWay[],
  near: (lon: number, lat: number) => boolean,
) {
  const from = ways.length;
  const vt = new VectorTile(new PbfReader(new Uint8Array(buf)));
  const seg = vt.layers.segment;
  if (!seg) return;
  const conn = vt.layers.connector;
  // Connectors by global position.
  const atPos = new Map<number, { gid: string; id: number }>();
  const byGid = new Map<string, { x: number; y: number }>();
  for (let i = 0; conn && i < conn.length; i++) {
    const f = conn.feature(i);
    const p = f.properties as Record<string, unknown>;
    const pt = f.loadGeometry()[0]?.[0];
    if (!pt) continue;
    const gid = String(p.id ?? '');
    atPos.set(pk(tx * EXT + pt.x, ty * EXT + pt.y), { gid, id: osmIdOf(p.sources, 'n') ?? idOf(`c:${gid}`) });
    byGid.set(gid, { x: pt.x, y: pt.y });
  }
  type Cut = { along: number; gx: number; gy: number; id: number };
  const cutsBy = new Map<string, Cut[]>();
  for (let i = 0; i < seg.length; i++) {
    const f = seg.feature(i);
    const p = f.properties as Record<string, unknown>;
    if (p.subtype !== 'road') continue;
    const tags = roadTags(p);
    if (!tags) continue;
    const sid = String(p.id ?? `${tx}/${ty}/${i}`);
    const own = new Set<string>();
    for (const c of (json(p.connectors) as { connector_id: string }[] | undefined) ?? []) own.add(c.connector_id);
    const runs: (number | Cut)[][] = [];
    const lines = f.loadGeometry();
    // Tiles drop bends from a street, junctions with side streets among them: put every junction it
    // lists back on the street, where it is closest.
    for (const gid of own) {
      const c = byGid.get(gid);
      if (!c) continue;
      let best = 16, bl = -1, bk = -1;
      for (let l = 0; l < lines.length && best > 0; l++) {
        const line = lines[l];
        for (let k = 0; k < line.length; k++) if (line[k].x === c.x && line[k].y === c.y) best = 0;
        for (let k = 0; best > 0 && k < line.length - 1; k++) {
          const d = distToSeg(c.x, c.y, line[k].x, line[k].y, line[k + 1].x, line[k + 1].y);
          if (d < best) {
            best = d;
            bl = l;
            bk = k;
          }
        }
      }
      if (best > 0 && bl >= 0) lines[bl].splice(bk + 1, 0, { x: c.x, y: c.y } as (typeof lines)[0][0]);
    }
    for (const line of lines) {
      let run: (number | Cut)[] = [];
      const vertex = (x: number, y: number) => {
        const gx = tx * EXT + x, gy = ty * EXT + y;
        const key = pk(gx, gy);
        const c = atPos.get(key);
        const id = c && own.has(c.gid) ? c.id : idOf(`${sid}:${gx}:${gy}`);
        if (!nodes.has(id)) nodes.set(id, [lonOf(gx, 14), latOf(gy, 14)]);
        return id;
      };
      const cut = (x: number, y: number): Cut => {
        // On a vertical edge (x = 0 or 4096) the position along it is y, and the other way round.
        const edge = x <= 0 ? `v${tx}:${ty}` : x >= EXT ? `v${tx + 1}:${ty}` : y <= 0 ? `h${ty}:${tx}` : `h${ty + 1}:${tx}`;
        // The id comes once the tile's cuts are counted.
        const c: Cut = { along: edge[0] === 'v' ? y : x, gx: tx * EXT + x, gy: ty * EXT + y, id: 0 };
        let l = cutsBy.get(`${sid}|${edge}`);
        if (!l) cutsBy.set(`${sid}|${edge}`, (l = []));
        l.push(c);
        return c;
      };
      const inside = (x: number, y: number) => x >= 0 && x <= EXT && y >= 0 && y <= EXT;
      for (let k = 0; k < line.length; k++) {
        const q = line[k];
        if (k === 0) {
          if (inside(q.x, q.y)) run.push(vertex(q.x, q.y));
          continue;
        }
        const o = line[k - 1];
        const clip = clipSeg(o.x, o.y, q.x, q.y);
        if (!clip) {
          if (run.length) runs.push(run);
          run = [];
          continue;
        }
        const [t0, t1] = clip;
        if (t0 > 0) {
          // Entering the tile.
          if (run.length) runs.push(run);
          run = [cut(o.x + (q.x - o.x) * t0, o.y + (q.y - o.y) * t0)];
        } else if (!run.length) run.push(vertex(o.x, o.y));
        if (t1 < 1) {
          run.push(cut(o.x + (q.x - o.x) * t1, o.y + (q.y - o.y) * t1));
          runs.push(run);
          run = [];
        } else run.push(vertex(q.x, q.y));
      }
      if (run.length) runs.push(run);
    }
    let part = 0;
    for (const r of runs) {
      if (r.length < 2) continue;
      ways.push({ type: 'way', id: idOf(`${sid}:${tx}:${ty}:${part++}`), nodes: r as unknown as number[], tags });
    }
  }
  // Number the cuts along each edge; the neighbour sees the same cuts in the same order.
  for (const [key, l] of cutsBy) {
    l.sort((a, b) => a.along - b.along);
    l.forEach((c, k) => {
      c.id = idOf(`${key}:${k}`);
      if (!nodes.has(c.id)) nodes.set(c.id, [lonOf(c.gx, 14), latOf(c.gy, 14)]);
    });
  }
  // Swap the cuts for their ids, and drop streets nowhere near the region.
  for (let w = from; w < ways.length; w++) {
    const n = ways[w].nodes as unknown as (number | Cut)[];
    ways[w].nodes = n.map((v) => (typeof v === 'number' ? v : v.id));
  }
  for (let w = ways.length - 1; w >= from; w--) {
    if (!ways[w].nodes.some((id) => {
      const c = nodes.get(id);
      return !!c && near(c[0], c[1]);
    })) ways.splice(w, 1);
  }
}

function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(ax + dx * t - px, ay + dy * t - py);
}

/** A global pixel position as one number (z14: under 2^26 a side). */
const pk = (gx: number, gy: number) => (gx + 1024) * 2 ** 27 + (gy + 1024);

/** Liang–Barsky: the part of o→q inside the tile's square, as [t0, t1], or null. */
function clipSeg(x0: number, y0: number, x1: number, y1: number): [number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  const p = [-dx, dx, -dy, dy], q = [x0, EXT - x0, y0, EXT - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
      continue;
    }
    const r = q[i] / p[i];
    if (p[i] < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  // Only touching the edge: the point is a corner of the street on either side, not a crossing.
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

/** OSM-style tags for a street: class, one-way, speed limit, who may use it. */
function roadTags(p: Record<string, unknown>): Tags | null {
  const cls = String(p.class ?? 'unknown');
  const sub = typeof p.subclass === 'string' ? p.subclass : '';
  let hw = cls === 'unknown' ? 'road' : cls;
  if (sub === 'link' && /^(motorway|trunk|primary|secondary|tertiary)$/.test(cls)) hw = `${cls}_link`;
  if (!/^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|pedestrian|footway|path|cycleway|steps|road)$/.test(hw)) return null;
  const t: Tags = { highway: hw };
  if (cls === 'service' && /^(driveway|alley|parking_aisle)$/.test(sub)) t.service = sub;
  const name = p['@name'];
  if (typeof name === 'string' && name) t.name = name;
  const whole = (r: { between?: number[] }) => !r.between || r.between[1] - r.between[0] >= 0.5;
  const cars = (m?: string[]) => !m || m.some((x) => /^(motor_vehicle|car|vehicle)$/.test(x));
  for (const r of (json(p.access_restrictions) as { access_type: string; when?: Record<string, unknown>; between?: number[] }[] | undefined) ?? []) {
    if (r.access_type !== 'denied' || !whole(r)) continue;
    const w = r.when ?? {};
    const mode = w.mode as string[] | undefined;
    const other = Object.keys(w).some((k) => k !== 'mode' && k !== 'heading');
    if (other) continue;
    if (w.heading === 'backward' && cars(mode)) t.oneway = 'yes';
    else if (w.heading === 'forward' && cars(mode)) t.oneway = '-1';
    else if (!w.heading) {
      if (!mode) t.access = 'no';
      else {
        if (cars(mode)) t.motor_vehicle = 'no';
        if (mode.includes('foot')) t.foot = 'no';
      }
    }
  }
  for (const r of (json(p.speed_limits) as { max_speed?: { value: number; unit: string }; when?: unknown; between?: number[] }[] | undefined) ?? []) {
    if (r.when || !r.max_speed || !whole(r)) continue;
    t.maxspeed = r.max_speed.unit === 'mph' ? `${r.max_speed.value} mph` : String(r.max_speed.value);
    break;
  }
  return t;
}

// ---------- areas ----------

/** The tags parseRegion looks at, from OSM's own (source_tags) or Overture's class. */
function areaTags(p: Record<string, unknown>): Tags | null {
  const src = (json(p.source_tags) as Tags | undefined) ?? {};
  const cls = String(p.class ?? ''), sub = String(p.subtype ?? '');
  const name = typeof p['@name'] === 'string' ? (p['@name'] as string) : undefined;
  const t: Tags = {};
  const lu = src.landuse ?? (sub === 'residential' ? 'residential' : sub === 'developed' ? cls : '');
  const am = src.amenity ?? (sub === 'education' ? cls : '');
  const le = src.leisure ?? (sub === 'park' || sub === 'recreation' || sub === 'horticulture' ? cls : '');
  if (/^(school|kindergarten|college|university)$/.test(am)) t.amenity = am;
  else if (/^(park|playground|sports_centre|pitch|stadium|garden)$/.test(le)) t.leisure = le;
  else if (/^(residential|commercial|retail|industrial)$/.test(lu)) t.landuse = lu;
  else return null;
  if (name) t.name = name;
  return t;
}

// ---------- shops, offices, services ----------

/** Businesses run from someone's home, and groups that aren't a place of work. */
const NOT_A_PLACE = /^(home_service|building_or_construction_service|event_or_party_service|social_or_community_service|civic_organization|religious_organization|political_organization|sport_league|youth_organization|family_service|labor_union|psychic_advising|undefined|historic_site|monument|bridge|river|land_feature|geographic_entities|cemetery|parking|atm|public_plaza|park|playground|garden|sport_field|skate_park|campground|apartment|condominium|private_lodging|senior_living_facility)$/;

/**
 * OSM-style tags for an Overture place, from its category: the shop/amenity/office/... the building
 * it sits in is then classified by. Closed or doubtful places are left out.
 */
function placeTags(p: Record<string, unknown>): Tags | null {
  if (p.operating_status && p.operating_status !== 'open') return null;
  if (typeof p.confidence === 'number' && p.confidence < 0.6) return null;
  const c = String(p.basic_category ?? '');
  if (!c || NOT_A_PLACE.test(c)) return null;
  const top = String((json(p.taxonomy) as { hierarchy?: string[] } | undefined)?.hierarchy?.[0] ?? '');
  const t = tagsFor(c, top);
  if (!t) return null;
  const name = p['@name'];
  if (typeof name === 'string' && name) t.name = name;
  t.source = 'overture';
  return t;
}

function tagsFor(c: string, top: string): Tags | null {
  const A = (amenity: string): Tags => ({ amenity });
  const S = (shop: string): Tags => ({ shop });
  // Food and drink.
  if (/^(bar|lounge|brewery|winery|distillery|pub|alcoholic_beverage_venue|dance_club|comedy_club)$/.test(c)) return A(/club/.test(c) ? 'nightclub' : 'bar');
  if (/fast_food|smoothie|juice|ice_cream|food_truck/.test(c)) return A('fast_food');
  if (/coffee|cafe|tea_room|bakery_cafe/.test(c)) return A('cafe');
  if (/restaurant|eatery|diner|food_court|food_and_drink|non_alcoholic_beverage_venue/.test(c)) return A('restaurant');
  // Health.
  if (/^hospital$/.test(c)) return A('hospital');
  if (/dental/.test(c)) return A('dentist');
  if (/pharmacy|drug_store/.test(c)) return A('pharmacy');
  if (/veterinar|animal_hospital/.test(c)) return A('veterinary');
  if (/nursing|assisted_living/.test(c)) return A('nursing_home');
  if (/clinic|health|medic|care_facility|diagnostic|surgery|rehabilitation|therapy|chiropract|optometr|eye_care|urgent_care|emergency/.test(c) || top === 'health_care') return A('clinic');
  // Schools.
  if (/^(elementary_school|middle_school|high_school|primary_school|secondary_school|school)$/.test(c)) return A('school');
  if (/preschool|kindergarten|child_care|day_care/.test(c)) return A('kindergarten');
  if (/college|university/.test(c)) return A('college');
  if (/driving_school/.test(c)) return A('driving_school');
  if (/music_school|language_school|specialty_school|tutoring|educational_service|place_of_learning|^education$/.test(c)) return { office: 'educational_institution' };
  // Government and community.
  if (/police/.test(c)) return A('police');
  if (/fire_station/.test(c)) return A('fire_station');
  if (/post_office/.test(c)) return A('post_office');
  if (/courthouse/.test(c)) return A('courthouse');
  if (/jail|prison/.test(c)) return A('prison');
  if (/library/.test(c)) return A('library');
  if (/community_center|community_centre/.test(c)) return A('community_centre');
  if (/government|town_hall|city_hall|public_utility|utility_provider|school_district_office|military/.test(c)) return { office: 'government' };
  if (/place_of_worship/.test(c)) return A('place_of_worship');
  // Money.
  if (/bank|credit_union/.test(c)) return A('bank');
  // Lodging.
  if (/hotel|motel|resort/.test(c)) return { tourism: 'hotel' };
  if (/lodging|inn|bed_and_breakfast|hostel/.test(c)) return { tourism: 'guest_house' };
  // Culture and fun.
  if (/museum|art_gallery|^gallery$/.test(c)) return { tourism: c.includes('museum') ? 'museum' : 'gallery' };
  if (/zoo|aquarium/.test(c)) return { tourism: 'zoo' };
  if (/amusement|theme_park|water_park/.test(c)) return { tourism: 'theme_park' };
  if (/movie_theater|cinema/.test(c)) return A('cinema');
  if (/theat|performing_arts|music_venue|concert|event_venue|arts_and_entertainment|arts_and_crafts_space/.test(c)) return A('theatre');
  if (/casino|gaming_venue|arcade/.test(c)) return A('casino');
  if (/stadium|arena/.test(c)) return { leisure: 'stadium' };
  if (/gym|fitness|sport_or_fitness|sport_or_recreation_club|skating_rink|swimming_pool|bowling|sports_and_recreation/.test(c)) return { leisure: 'sports_centre' };
  // Getting about.
  if (/gas_station|fueling_station/.test(c)) return A('fuel');
  if (/car_wash/.test(c)) return A('car_wash');
  if (/car_rental|vehicle_rental|rental_service/.test(c)) return A('car_rental');
  if (/train_station|bus_station|airport|public_transit|transit_facility/.test(c)) return { amenity: 'bus_station' };
  if (/auto_dealer|vehicle_dealer|automotive|vehicle_service|vehicle_parts|car_repair|auto_repair|tire/.test(c)) return S('car_repair');
  // Shops.
  if (/farmers_market|^market$/.test(c)) return A('marketplace');
  if (/supermarket|grocery|convenience|food_and_beverage_store|warehouse_club/.test(c)) return S(/convenience/.test(c) ? 'convenience' : 'supermarket');
  if (/shopping_mall|^shopping$/.test(c)) return S('mall');
  if (/department_store/.test(c)) return S('department_store');
  if (/book|music|toys|games|gift|art_supply|arts_crafts/.test(c)) return S('gift');
  if (/store|shop|retail|boutique|kiosk|florist|outlet|dealer|second_hand|pawn/.test(c) || top === 'shopping') return S('retail');
  // Work places that make things.
  if (/manufactur|factory|industrial|machine|wholesal|supplier|distributor|warehouse|storage_facility|shipping|logistics|transportation_and_storage|energy|recycling|farm|agricultur/.test(c)) return { craft: 'industry' };
  // Offices and services with a front door.
  if (/service|office|attorney|law|agency|consult|real_estate|insurance|accountant|studio|salon|spa|barber|laundry|repair|clinic|agent|station|media|telecom|research|travel/.test(c)) return { office: 'company' };
  if (/^(services_and_business|lifestyle_services|business_and_professional_services)$/.test(top)) return { office: 'company' };
  return null;
}
