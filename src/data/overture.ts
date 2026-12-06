/**
 * Building footprints and address points from Overture Maps, to fill in every building
 * OpenStreetMap lacks:
 *  - buildings: OSM merged with Microsoft and Google ML footprints (traced from imagery) and Esri
 *    community buildings, worldwide;
 *  - addresses: official address registers (the US DOT National Address Database, OpenAddresses
 *    and national registries), which catch houses newer than the traced imagery.
 * Each theme ships as one PMTiles archive per release; only the z14 tiles over a region are
 * fetched (HTTP range requests, a few hundred kB per town). Releases expire after ~60 days, so the
 * current one is looked up in Overture's STAC catalog.
 */
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { BBox } from '../shared/types';
import type { Tags } from './tags';

const STAC = 'https://stac.overturemaps.org/catalog.json';
const Z = 14;

/** A footprint from Overture, as a closed lon/lat ring. */
export interface ExtraBuilding {
  id: number;
  coords: number[];
  tags: Tags;
}

/** An official address point: lon, lat and "number street #unit". */
export type AddressPoint = [number, number, string];

const archives = new Map<string, Promise<{ release: string; tiles: PMTiles }>>();

async function getJson(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r.json();
}

/** The current release's archive for a theme ('buildings', 'addresses', 'transportation', ...). */
export function openArchive(theme: string) {
  let a = archives.get(theme);
  if (!a) {
    a = (async () => {
      const root = await getJson(STAC);
      const release: string = root.latest;
      const cat = await getJson(new URL(`${release}/${theme}/catalog.json`, STAC).href);
      const link = (cat.links as { rel: string; href: string }[]).find((l) => l.rel === 'pmtiles');
      if (!link) throw new Error(`Overture ${theme} archive not listed`);
      return { release, tiles: new PMTiles(link.href) };
    })().catch((e) => {
      archives.delete(theme);
      throw e;
    });
    archives.set(theme, a);
  }
  return a;
}

const lon2x = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const lat2y = (lat: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z);
};

/** Stable negative id from an Overture GUID (OSM ids are positive). */
export function idOf(s: string): number {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13);
  }
  return -((a >>> 0) * 0x100000 + ((b >>> 0) & 0xfffff) + 1);
}

export function ringArea(c: number[]) {
  let a = 0;
  for (let i = 0; i < c.length - 2; i += 2) a += c[i] * c[i + 3] - c[i + 2] * c[i + 1];
  return Math.abs(a / 2);
}

/** OSM-style tags from Overture's subtype / class / floors / name. */
function tagsOf(p: Record<string, unknown>, osm = false): Tags {
  const t: Tags = osm ? {} : { source: 'overture' };
  const cls = typeof p.class === 'string' ? p.class : '';
  const sub = typeof p.subtype === 'string' ? p.subtype : '';
  const SUB: Record<string, string> = {
    residential: 'residential', commercial: 'commercial', industrial: 'industrial', education: 'school',
    medical: 'hospital', religious: 'church', civic: 'civic', agricultural: 'barn', outbuilding: 'shed',
    service: 'service', transportation: 'transportation', military: 'barracks', entertainment: 'commercial',
  };
  // A plain "residential" footprint is classified like an untagged building in a residential area.
  t.building = cls || (sub === 'residential' ? 'yes' : SUB[sub]) || 'yes';
  if (sub === 'residential' && !cls) t['overture:residential'] = 'yes';
  if (typeof p.num_floors === 'number' && p.num_floors > 0) t['building:levels'] = String(p.num_floors);
  const name = p['@name'] ?? p.name;
  if (typeof name === 'string' && name) t.name = name;
  return t;
}

/** The OSM id behind an Overture feature ("w123@4" -> 123 for ways), if it came from OSM. */
export function osmIdOf(sources: unknown, kind: 'w' | 'n'): number | null {
  if (typeof sources !== 'string') return null;
  const m = new RegExp(`"record_id":"${kind}(\\d+)@`).exec(sources);
  return m ? Number(m[1]) : null;
}

/**
 * Every Overture building over the bbox that OSM doesn't already provide (with `withOsm`, every
 * building: OSM's keep their OSM ids), and every address point. Buildings cut by tile edges come
 * back once each (the largest piece).
 */
export async function overtureRegion(
  bbox: BBox,
  progress: (done: number, total: number) => void,
  withOsm = false,
): Promise<{ release: string; buildings: ExtraBuilding[]; addresses: AddressPoint[] }> {
  const [bld, adr] = await Promise.all([openArchive('buildings'), openArchive('addresses')]);
  const cells: [number, number][] = [];
  for (let x = lon2x(bbox[0]); x <= lon2x(bbox[2]); x++) for (let y = lat2y(bbox[3]); y <= lat2y(bbox[1]); y++) cells.push([x, y]);
  const jobs: [PMTiles, 'b' | 'a', number, number][] = [
    ...cells.map(([x, y]) => [bld.tiles, 'b', x, y] as [PMTiles, 'b', number, number]),
    ...cells.map(([x, y]) => [adr.tiles, 'a', x, y] as [PMTiles, 'a', number, number]),
  ];
  const best = new Map<string, { area: number; b: ExtraBuilding }>();
  const addresses = new Map<string, AddressPoint>();
  let done = 0;
  const total = jobs.length;
  progress(0, total);
  // A few tiles in flight at once.
  const worker = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const [tiles, kind, x, y] = j;
      const r = await fetchTile(tiles, Z, x, y);
      if (r && kind === 'b') {
        const layer = new VectorTile(new PbfReader(new Uint8Array(r))).layers.building;
        for (let i = 0; layer && i < layer.length; i++) {
          const f = layer.feature(i);
          const p = f.properties as Record<string, unknown>;
          if (p.is_underground === true) continue;
          // OSM buildings come from Overpass with their full tags (unless asked for here).
          const osm = String(p['@geometry_source'] ?? '').includes('OpenStreetMap');
          if (osm && !withOsm) continue;
          const gid = String(p.id ?? `${x}/${y}/${i}`);
          const way = osm ? osmIdOf(p.sources, 'w') : null;
          const g = f.toGeoJSON(x, y, Z).geometry;
          const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
          for (const poly of polys) {
            const ring = poly[0];
            if (!ring || ring.length < 4) continue;
            const coords: number[] = [];
            for (const [lon, lat] of ring) coords.push(lon, lat);
            const area = ringArea(coords);
            const prev = best.get(gid);
            if (!prev || area > prev.area) best.set(gid, { area, b: { id: way ?? idOf(gid), coords, tags: tagsOf(p, osm) } });
          }
        }
      } else if (r) {
        const layer = new VectorTile(new PbfReader(new Uint8Array(r))).layers.address;
        for (let i = 0; layer && i < layer.length; i++) {
          const f = layer.feature(i);
          const p = f.properties as Record<string, unknown>;
          const g = f.toGeoJSON(x, y, Z).geometry;
          if (g.type !== 'Point') continue;
          const [lon, lat] = g.coordinates;
          if (lon < bbox[0] - 0.002 || lon > bbox[2] + 0.002 || lat < bbox[1] - 0.002 || lat > bbox[3] + 0.002) continue;
          const label = `${p.number ?? ''} ${p.street ?? ''}`.trim() + (p.unit ? ` #${p.unit}` : '');
          addresses.set(String(p.id ?? `${label}@${lon},${lat}`), [lon, lat, label]);
        }
      }
      progress(++done, total);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { release: bld.release, buildings: [...best.values()].map((v) => v.b), addresses: [...addresses.values()] };
}

/**
 * Recent tiles, shared by neighbouring regions (each tile overlaps two or more of them), so a row of
 * towns downloads each tile once.
 */
const recent = new Map<string, Promise<ArrayBuffer | null>>();
const RECENT = 96;

export function fetchTile(tiles: PMTiles, z: number, x: number, y: number): Promise<ArrayBuffer | null> {
  const key = `${tiles.source.getKey()}/${z}/${x}/${y}`;
  let p = recent.get(key);
  if (p) {
    recent.delete(key);
    recent.set(key, p);
    return p;
  }
  p = (async () => {
    let err: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await tiles.getZxy(z, x, y);
        return r ? r.data : null;
      } catch (e) {
        err = e;
        await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
      }
    }
    throw new Error(`Overture tile ${z}/${x}/${y}: ${(err as Error)?.message ?? err}`);
  })();
  p.catch(() => recent.delete(key));
  recent.set(key, p);
  while (recent.size > RECENT) recent.delete(recent.keys().next().value!);
  return p;
}
