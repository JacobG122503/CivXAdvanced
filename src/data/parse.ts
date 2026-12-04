/**
 * Overpass JSON -> compact, transferable typed arrays.
 * parseRegion: buildings (classified), routable ways, render geometry for one region.
 * parseTile: major roads and places for one inter-city super-tile.
 */
import { bboxContains, pointInRing, ringArea } from '../shared/geo';
import type {
  BBox, Places, RegionRenderPayload, RegionSimPayload, RoadData, TilePayload, TileRenderPayload,
} from '../shared/types';
import { KIND, ROLE } from '../shared/types';
import { classifyBuilding, highwayClass, roadProps, rolesFromPoiTags, type Tags } from './tags';
import { CONFIG } from '../config';

export interface OsmNode { type: 'node'; id: number; lat: number; lon: number; tags?: Tags }
export interface OsmWay { type: 'way'; id: number; nodes: number[]; tags?: Tags }
export type OsmElement = OsmNode | OsmWay | { type: 'relation' | 'count'; id: number; tags?: Tags };

interface Poly {
  id: number;
  tags: Tags;
  coords: number[];
  minX: number; minY: number; maxX: number; maxY: number;
}

/** A coarse bucket grid of polygon bounding boxes, for point-in-polygon lookups. */
class PolyGrid {
  private cells = new Map<number, Poly[]>();
  constructor(private cell: number) {}
  private key(ix: number, iy: number) {
    return ix * 1000003 + iy;
  }
  add(p: Poly) {
    const c = this.cell;
    for (let ix = Math.floor(p.minX / c); ix <= Math.floor(p.maxX / c); ix++)
      for (let iy = Math.floor(p.minY / c); iy <= Math.floor(p.maxY / c); iy++) {
        const k = this.key(ix, iy);
        let arr = this.cells.get(k);
        if (!arr) this.cells.set(k, (arr = []));
        arr.push(p);
      }
  }
  find(x: number, y: number, pred?: (p: Poly) => boolean): Poly | undefined {
    const arr = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell)));
    if (!arr) return undefined;
    for (const p of arr) {
      if (x < p.minX || x > p.maxX || y < p.minY || y > p.maxY) continue;
      if (pred && !pred(p)) continue;
      if (pointInRing(x, y, p.coords)) return p;
    }
    return undefined;
  }
}

function toPoly(w: OsmWay, coord: (id: number) => [number, number] | undefined): Poly | null {
  const n = w.nodes;
  if (n.length < 4 || n[0] !== n[n.length - 1]) return null;
  const coords: number[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of n) {
    const c = coord(id);
    if (!c) return null;
    coords.push(c[0], c[1]);
    if (c[0] < minX) minX = c[0];
    if (c[0] > maxX) maxX = c[0];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxY) maxY = c[1];
  }
  return { id: w.id, tags: w.tags ?? {}, coords, minX, minY, maxX, maxY };
}

/** Area-weighted centroid of a ring, falling back to the vertex mean. */
function centroid(c: number[]): [number, number] {
  let a = 0, cx = 0, cy = 0;
  const x0 = c[0], y0 = c[1];
  for (let i = 0; i < c.length - 2; i += 2) {
    const x1 = c[i] - x0, y1 = c[i + 1] - y0, x2 = c[i + 2] - x0, y2 = c[i + 3] - y0;
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-14) {
    let sx = 0, sy = 0;
    const k = c.length / 2 - 1;
    for (let i = 0; i < c.length - 2; i += 2) {
      sx += c[i];
      sy += c[i + 1];
    }
    return [sx / k, sy / k];
  }
  return [x0 + cx / (3 * a), y0 + cy / (3 * a)];
}

function nodeIndex(elements: OsmElement[]) {
  const m = new Map<number, [number, number]>();
  for (const e of elements) if (e.type === 'node') m.set(e.id, [(e as OsmNode).lon, (e as OsmNode).lat]);
  return (id: number) => m.get(id);
}

/** Pack routable ways into RoadData. */
function packRoads(ways: OsmWay[], coord: (id: number) => [number, number] | undefined, filter: (cls: number) => boolean): RoadData {
  const wayIds: number[] = [], wayClass: number[] = [], wayFlags: number[] = [], waySpeed: number[] = [];
  const wayNodeStart: number[] = [0], wayNodes: number[] = [];
  const nodeSeen = new Set<number>();
  const nodeIds: number[] = [], nodeLng: number[] = [], nodeLat: number[] = [];
  for (const w of ways) {
    const t = w.tags ?? {};
    const cls = highwayClass(t);
    if (cls < 0 || !filter(cls)) continue;
    const ids: number[] = [];
    for (const id of w.nodes) {
      const c = coord(id);
      if (!c) continue;
      ids.push(id);
      if (!nodeSeen.has(id)) {
        nodeSeen.add(id);
        nodeIds.push(id);
        nodeLng.push(c[0]);
        nodeLat.push(c[1]);
      }
    }
    if (ids.length < 2) continue;
    const { flags, speed } = roadProps(t, cls);
    wayIds.push(w.id);
    wayClass.push(cls);
    wayFlags.push(flags);
    waySpeed.push(speed);
    for (const id of ids) wayNodes.push(id);
    wayNodeStart.push(wayNodes.length);
  }
  return {
    wayCount: wayIds.length,
    wayIds: Float64Array.from(wayIds),
    wayClass: Uint8Array.from(wayClass),
    wayFlags: Uint8Array.from(wayFlags),
    waySpeed: Float32Array.from(waySpeed),
    wayNodeStart: Uint32Array.from(wayNodeStart),
    wayNodes: Float64Array.from(wayNodes),
    nodeIds: Float64Array.from(nodeIds),
    nodeLng: Float64Array.from(nodeLng),
    nodeLat: Float64Array.from(nodeLat),
  };
}

/** Road polylines for drawing, built from packed RoadData. */
function roadRender(r: RoadData) {
  const idx = new Map<number, number>();
  for (let i = 0; i < r.nodeIds.length; i++) idx.set(r.nodeIds[i], i);
  const coords = new Float64Array(r.wayNodes.length * 2);
  for (let i = 0; i < r.wayNodes.length; i++) {
    const k = idx.get(r.wayNodes[i])!;
    coords[i * 2] = r.nodeLng[k];
    coords[i * 2 + 1] = r.nodeLat[k];
  }
  return { start: r.wayNodeStart.slice(), coords, cls: r.wayClass.slice() };
}

export interface ParsedRegion {
  sim: RegionSimPayload;
  render: RegionRenderPayload;
}

export function parseRegion(elements: OsmElement[], regionId: number, bbox: BBox): ParsedRegion {
  const coord = nodeIndex(elements);
  const roadsWays: OsmWay[] = [];
  const buildingPolys: Poly[] = [];
  const parkPolys: Poly[] = [];
  const landuse = new PolyGrid(0.005);
  const schoolGrid = new PolyGrid(0.005);
  const schoolAreas: Poly[] = [];
  const pois: { x: number; y: number; roles: number; name?: string }[] = [];

  for (const e of elements) {
    if (e.type === 'node') {
      const n = e as OsmNode;
      if (n.tags && (n.tags.shop || n.tags.amenity || n.tags.office || n.tags.tourism || n.tags.leisure || n.tags.craft)) {
        const roles = rolesFromPoiTags(n.tags);
        if (roles) pois.push({ x: n.lon, y: n.lat, roles, name: n.tags.name });
      }
      continue;
    }
    if (e.type !== 'way') continue;
    const w = e as OsmWay;
    const t = w.tags;
    if (!t) continue;
    if (t.building && t.building !== 'no') {
      const p = toPoly(w, coord);
      if (p) buildingPolys.push(p);
      continue;
    }
    if (t.highway) {
      roadsWays.push(w);
      continue;
    }
    if (t.landuse) {
      const p = toPoly(w, coord);
      if (p) landuse.add(p);
      continue;
    }
    if (t.amenity === 'school' || t.amenity === 'kindergarten') {
      const p = toPoly(w, coord);
      if (p) {
        schoolGrid.add(p);
        if (t.amenity === 'school') schoolAreas.push(p);
      }
      continue;
    }
    if (t.leisure) {
      const p = toPoly(w, coord);
      if (p) parkPolys.push(p);
    }
  }

  // POIs -> the building they sit in.
  const bGrid = new PolyGrid(0.002);
  for (const p of buildingPolys) bGrid.add(p);
  const poiRoles = new Map<number, number>();
  const poiCount = new Map<number, number>();
  const poiName = new Map<number, string>();
  for (const poi of pois) {
    const b = bGrid.find(poi.x, poi.y);
    if (!b) continue;
    poiRoles.set(b.id, (poiRoles.get(b.id) ?? 0) | poi.roles);
    poiCount.set(b.id, (poiCount.get(b.id) ?? 0) + 1);
    if (poi.name && !poiName.has(b.id)) poiName.set(b.id, poi.name);
  }

  // Classify buildings this region owns (centroid inside its bbox).
  const ids: number[] = [], cxs: number[] = [], cys: number[] = [], areas: number[] = [];
  const roles: number[] = [], kinds: number[] = [], homeCap: number[] = [], jobCap: number[] = [], schoolCap: number[] = [];
  const names: Record<number, string> = {};
  const bStart: number[] = [0];
  const bCoords: number[] = [];
  const schoolHasBuilding = new Set<number>();

  const push = (p: Poly, cls: { roles: number; kind: number; homeCap: number; jobCap: number; schoolCap: number }, c: [number, number], area: number, name?: string) => {
    const i = ids.length;
    ids.push(p.id);
    cxs.push(c[0]);
    cys.push(c[1]);
    areas.push(area);
    roles.push(cls.roles);
    kinds.push(cls.kind);
    homeCap.push(cls.homeCap);
    jobCap.push(cls.jobCap);
    schoolCap.push(cls.schoolCap);
    if (name) names[i] = name;
    for (const v of p.coords) bCoords.push(v);
    bStart.push(bCoords.length / 2);
  };

  for (const p of buildingPolys) {
    const c = centroid(p.coords);
    if (!bboxContains(bbox, c[0], c[1])) continue;
    const area = ringArea(p.coords, 0, p.coords.length);
    const lu = landuse.find(c[0], c[1], (q) => q.tags.landuse !== 'residential') ?? landuse.find(c[0], c[1]);
    const school = schoolGrid.find(c[0], c[1]);
    if (school && school.tags.amenity === 'school') schoolHasBuilding.add(school.id);
    const cls = classifyBuilding(p.tags, area, {
      landuse: lu?.tags.landuse,
      inSchoolGrounds: !!school && school.tags.amenity === 'school',
      poiRoles: poiRoles.get(p.id) ?? 0,
      poiCount: poiCount.get(p.id) ?? 0,
    });
    const t = p.tags;
    const addr = t['addr:street'] ? `${t['addr:street']} ${t['addr:housenumber'] ?? ''}`.trim() : undefined;
    push(p, cls, c, area, t.name ?? poiName.get(p.id) ?? addr);
  }

  // School grounds mapped without any building: the grounds themselves are the school.
  for (const s of schoolAreas) {
    if (schoolHasBuilding.has(s.id)) continue;
    const c = centroid(s.coords);
    if (!bboxContains(bbox, c[0], c[1])) continue;
    const area = ringArea(s.coords, 0, s.coords.length);
    const seats = Math.max(60, Math.min(1500, Math.round(area / 25)));
    push(s, { roles: ROLE.SCHOOL | ROLE.WORK, kind: KIND.SCHOOL, homeCap: 0, jobCap: Math.max(5, Math.round(seats / 12)), schoolCap: seats }, c, area, s.tags.name);
  }

  // Parks and playgrounds: leisure destinations, not buildings.
  for (const p of parkPolys) {
    const c = centroid(p.coords);
    if (!bboxContains(bbox, c[0], c[1])) continue;
    const area = ringArea(p.coords, 0, p.coords.length);
    if (area < 150) continue;
    const staffed = /^(sports_centre|stadium)$/.test(p.tags.leisure ?? '');
    push(p, { roles: ROLE.LEISURE | (staffed ? ROLE.WORK : 0), kind: KIND.PARK, homeCap: 0, jobCap: staffed ? 8 : 0, schoolCap: 0 }, c, area, p.tags.name);
  }

  const roads = packRoads(roadsWays, coord, () => true);
  const rr = roadRender(roads);
  const n = ids.length;
  const idsArr = Float64Array.from(ids);
  const kindArr = Uint8Array.from(kinds);
  return {
    sim: {
      regionId,
      bbox,
      buildings: {
        count: n,
        ids: idsArr,
        cx: Float64Array.from(cxs),
        cy: Float64Array.from(cys),
        area: Float32Array.from(areas),
        roles: Uint8Array.from(roles),
        kind: kindArr,
        homeCap: Uint16Array.from(homeCap),
        jobCap: Uint16Array.from(jobCap),
        schoolCap: Uint16Array.from(schoolCap),
        names,
      },
      roads,
    },
    render: {
      regionId,
      bbox,
      bCount: n,
      bIds: idsArr.slice(),
      bStart: Uint32Array.from(bStart),
      bCoords: Float64Array.from(bCoords),
      bKind: kindArr.slice(),
      roadCount: roads.wayCount,
      roadStart: rr.start,
      roadCoords: rr.coords,
      roadClass: rr.cls,
    },
  };
}

export interface ParsedTile {
  sim: TilePayload;
  render: TileRenderPayload;
}

export function parseTile(elements: OsmElement[], tileId: number, bbox: BBox): ParsedTile {
  const coord = nodeIndex(elements);
  const ways: OsmWay[] = [];
  const pl = { lng: [] as number[], lat: [] as number[], pop: [] as number[], type: [] as string[], names: [] as string[] };
  for (const e of elements) {
    if (e.type === 'way') ways.push(e as OsmWay);
    else if (e.type === 'node') {
      const n = e as OsmNode;
      const t = n.tags;
      if (!t?.place || !bboxContains(bbox, n.lon, n.lat)) continue;
      const def = CONFIG.estimate.placePopulation[t.place];
      if (!def) continue;
      const parsed = parseInt((t.population ?? '').replace(/[^\d]/g, ''), 10);
      pl.lng.push(n.lon);
      pl.lat.push(n.lat);
      pl.pop.push(parsed > 0 ? Math.min(parsed, def * 40) : def);
      pl.type.push(t.place);
      pl.names.push(t['name:en'] ?? t.name ?? t.place);
    }
  }
  const roads = packRoads(ways, coord, (cls) => cls <= 5);
  const rr = roadRender(roads);
  const places: Places = {
    count: pl.lng.length,
    lng: Float64Array.from(pl.lng),
    lat: Float64Array.from(pl.lat),
    pop: Float64Array.from(pl.pop),
    type: pl.type,
    names: pl.names,
  };
  return {
    sim: { tileId, bbox, roads, places },
    render: { tileId, count: roads.wayCount, start: rr.start, coords: rr.coords, cls: rr.cls },
  };
}

/** Every transferable buffer inside a payload (for postMessage). */
export function buffersOf(obj: unknown, out: ArrayBuffer[] = [], seen = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (!obj || typeof obj !== 'object') return out;
  if (ArrayBuffer.isView(obj)) {
    const b = obj.buffer as ArrayBuffer;
    if (!seen.has(b) && b.byteLength) {
      seen.add(b);
      out.push(b);
    }
    return out;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) buffersOf(v, out, seen);
  return out;
}
