/**
 * A world built from scratch: no buildings, no roads, nothing anyone made. Settlers found a town
 * where they stop (a main street and a road to the nearest town); from then on each town builds for
 * the people it has. Every month it looks at who lives there and puts up what's missing: homes
 * (with a few to spare), farms and grocers to feed everyone, a school when children need places,
 * jobs for the workers, a town hall, a clinic, parks, a library, later a hospital and a university.
 * New buildings go on free plots along the streets (shops and offices near the centre, farms and
 * factories at the edge); when the plots run out the town lays a new street (off a side of an old
 * one, or on from a street's end, joining up where it meets another). People who move on now and
 * then found a town of their own a few kilometres away, named in their language.
 *
 * Buildings and streets feed the rest of the sim exactly as real map data does: each map cell gets
 * its buildings (homes, jobs, school places, sectors) and streets as a region payload, and a cell
 * on screen also gets what to draw (3D buildings rising while they're built, streets, fields).
 */
import { fastDist } from '../shared/geo';
import {
  KIND, ROLE, SECTOR, WAY,
  type BBox, type RegionRenderPayload, type RegionSimPayload, type RoadData, type TilePayload, type TileRenderPayload,
} from '../shared/types';
import { Building } from '../world/buildings';
import type { Region } from '../world/region';
import { familyName, pickPool, poolOf } from './names';
import type { Person } from './person';
import { EV } from './registry';
import type { Sim } from './sim';
import { Terrain } from './terrain';
import { townName } from './townNames';

const KY = 110540;
const kxAt = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);
const TAU = Math.PI * 2;

/** Street classes (HIGHWAY_CLASSES indexes). */
export const CLS = { SECONDARY: 6, TERTIARY: 8, RESIDENTIAL: 11 } as const;
const HALF: Record<number, number> = { 6: 5, 8: 6, 11: 4 };
const KMH: Record<number, number> = { 6: 70, 8: 50, 11: 30 };

/** What gets built. */
export const LT = {
  HOUSE: 0, TERRACE: 1, APART: 2, TOWER: 3, SHOP: 4, CAFE: 5, GROCER: 6, OFFICE: 7, HOTEL: 8, WORKSHOP: 9, FACTORY: 10,
  FARM: 11, DEPOT: 12, SCHOOL: 13, CLINIC: 14, HOSPITAL: 15, HALL: 16, CULTURE: 17, PARK: 18, UNI: 19,
} as const;
const N_LT = 20;

type RGB = [number, number, number];
interface Spec {
  kind: number;
  roles: number;
  sector: number;
  w: [number, number];
  d: [number, number];
  fl: [number, number];
  /** Days to build. */
  days: [number, number];
  /** Setback from the street, m. */
  set: number;
  homes?: (fa: number, fl: number, w: number) => number;
  jobs?: (fa: number, fl: number) => number;
  seats?: (fa: number, fl: number) => number;
  col: RGB[];
}
const H = ROLE.HOME, W = ROLE.WORK, S = ROLE.SCHOOL, L = ROLE.LEISURE;
const r = Math.round;
const SPECS: Spec[] = [
  { kind: KIND.HOME, roles: H, sector: 0, w: [9, 12], d: [9, 12], fl: [1, 2], days: [45, 90], set: 5, homes: () => 1, col: [[178, 92, 64], [104, 108, 118], [146, 108, 82], [196, 176, 150], [160, 70, 55]] },
  { kind: KIND.HOME, roles: H, sector: 0, w: [24, 36], d: [9, 11], fl: [2, 3], days: [90, 150], set: 3, homes: (_fa, fl, w) => Math.max(3, r(w / 6)) * (fl >= 3 ? 2 : 1), col: [[158, 84, 62], [186, 140, 108], [120, 74, 60]] },
  { kind: KIND.HOME, roles: H, sector: 0, w: [18, 28], d: [13, 18], fl: [3, 6], days: [240, 400], set: 4, homes: (fa, fl) => Math.max(4, r((fa * fl) / 85)), col: [[206, 200, 188], [178, 168, 158], [190, 150, 120]] },
  { kind: KIND.HOME, roles: H, sector: 0, w: [22, 30], d: [22, 30], fl: [10, 28], days: [500, 900], set: 8, homes: (fa, fl) => r((fa * fl) / 80), col: [[150, 168, 188], [190, 194, 200], [120, 136, 156]] },
  { kind: KIND.WORK, roles: W | L, sector: SECTOR.RETAIL, w: [10, 14], d: [12, 16], fl: [1, 2], days: [60, 120], set: 2, jobs: (fa) => Math.max(3, r(fa / 25)), col: [[222, 206, 170], [200, 184, 150]] },
  { kind: KIND.LEISURE, roles: W | L, sector: SECTOR.FOOD, w: [9, 12], d: [10, 14], fl: [1, 2], days: [45, 90], set: 2, jobs: (fa) => Math.max(4, r(fa / 18)), col: [[204, 124, 92], [214, 180, 120]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.GROCERY, w: [14, 26], d: [18, 30], fl: [1, 1], days: [90, 150], set: 6, jobs: (fa) => Math.max(5, r(fa / 30)), col: [[228, 228, 218]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.OFFICE, w: [16, 24], d: [16, 22], fl: [2, 8], days: [200, 400], set: 4, jobs: (fa, fl) => r((fa * fl) / 22), col: [[176, 192, 208], [160, 170, 180], [200, 205, 210]] },
  { kind: KIND.WORK, roles: W | L, sector: SECTOR.HOTEL, w: [16, 22], d: [14, 20], fl: [3, 7], days: [250, 450], set: 5, jobs: (fa, fl) => Math.max(8, r((fa * fl) / 40)), col: [[220, 210, 190], [180, 150, 130]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.INDUSTRY, w: [12, 18], d: [14, 20], fl: [1, 1], days: [60, 120], set: 5, jobs: (fa) => Math.max(4, r(fa / 20)), col: [[150, 150, 146], [130, 120, 110]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.INDUSTRY, w: [30, 60], d: [25, 45], fl: [1, 2], days: [200, 360], set: 10, jobs: (fa) => r(fa / 35), col: [[128, 132, 138], [150, 156, 160], [112, 116, 110]] },
  { kind: KIND.WORK, roles: W | H, sector: SECTOR.FARM, w: [14, 20], d: [18, 24], fl: [1, 2], days: [60, 120], set: 10, homes: () => 1, jobs: (fa) => r(4 + fa / 90), col: [[150, 60, 46], [120, 84, 60]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.TRANSPORT, w: [22, 32], d: [20, 30], fl: [1, 1], days: [120, 200], set: 8, jobs: (fa) => r(fa / 30), col: [[140, 136, 126]] },
  { kind: KIND.SCHOOL, roles: S | W, sector: SECTOR.SCHOOL, w: [30, 46], d: [20, 30], fl: [1, 3], days: [240, 400], set: 10, seats: (fa, fl) => Math.max(120, r((fa * fl) / 7)), jobs: (fa, fl) => Math.max(8, r((fa * fl) / 7 / 14)), col: [[200, 150, 92]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.HEALTH, w: [14, 18], d: [14, 18], fl: [1, 2], days: [150, 250], set: 6, jobs: (fa, fl) => Math.max(8, r((fa * fl) / 20)), col: [[236, 236, 240]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.HEALTH, w: [40, 60], d: [30, 45], fl: [3, 7], days: [500, 800], set: 12, jobs: (fa, fl) => r((fa * fl) / 14), col: [[240, 240, 244], [220, 226, 232]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.GOVERNMENT, w: [20, 26], d: [16, 20], fl: [2, 3], days: [250, 400], set: 10, jobs: (fa, fl) => Math.max(10, r((fa * fl) / 22)), col: [[214, 194, 152]] },
  { kind: KIND.LEISURE, roles: W | L, sector: SECTOR.CULTURE, w: [18, 26], d: [18, 26], fl: [1, 3], days: [250, 400], set: 10, jobs: (fa, fl) => Math.max(5, r((fa * fl) / 45)), col: [[192, 172, 142], [170, 110, 90]] },
  { kind: KIND.PARK, roles: L, sector: 0, w: [40, 80], d: [40, 80], fl: [0, 0], days: [30, 60], set: 2, col: [[104, 156, 78]] },
  { kind: KIND.WORK, roles: W, sector: SECTOR.UNIVERSITY, w: [50, 70], d: [35, 50], fl: [3, 5], days: [600, 1000], set: 15, jobs: (fa, fl) => r((fa * fl) / 25), col: [[172, 120, 92], [190, 170, 140]] },
];
const PUBLIC = new Set<number>([LT.SHOP, LT.CAFE, LT.GROCER, LT.OFFICE, LT.HOTEL, LT.HALL, LT.CLINIC, LT.HOSPITAL, LT.CULTURE, LT.UNI]);
const EDGE = new Set<number>([LT.WORKSHOP, LT.FACTORY, LT.DEPOT]);
const FIELD_COLS: RGB[] = [[196, 178, 96], [150, 172, 82], [176, 150, 98], [128, 156, 72], [206, 190, 120]];

export interface Town {
  id: number;
  name: string;
  x: number;
  y: number;
  founded: number;
  founder: number;
  parent: number;
  pool: string;
  centre: number;
  /** People, households and age groups at the last count. */
  pop: number;
  hh: number;
  homeless: number;
  kids: number;
  adults: number;
  /** Totals of what stands. */
  homes: number;
  jobs: number;
  seats: number;
  sj: number[];
  n: number[];
  slots: number[];
  stubs: number[];
  ends: number[];
}
export interface Lot {
  id: number;
  town: number;
  x: number;
  y: number;
  w: number;
  d: number;
  ang: number;
  t: number;
  fl: number;
  start: number;
  done: number;
  homes: number;
  jobs: number;
  seats: number;
  name?: string;
  col: number;
}
interface Way {
  id: number;
  cls: number;
  town: number;
  nodes: number[];
}
interface Slot {
  x: number;
  y: number;
  /** Unit normal away from the street, and the street's direction (metric frame). */
  nx: number;
  ny: number;
  ang: number;
  town: number;
  used: boolean;
}
interface Stub {
  node: number;
  ang: number;
  town: number;
  used: boolean;
}
interface End {
  node: number;
  ang: number;
  cls: number;
  town: number;
  way: number;
  used: boolean;
}
interface Field {
  id: number;
  lot: number;
  x: number;
  y: number;
  w: number;
  d: number;
  ang: number;
  col: number;
}

/** Spatial hash over lng/lat cells of 0.001°. */
class Hash {
  m = new Map<number, number[]>();
  private static key(ix: number, iy: number) {
    return ix * 400000 + iy;
  }
  private span(x0: number, y0: number, x1: number, y1: number, f: (k: number) => void) {
    const a = Math.floor((x0 + 180) / 0.001), b = Math.floor((x1 + 180) / 0.001);
    const c = Math.floor((y0 + 90) / 0.001), d = Math.floor((y1 + 90) / 0.001);
    for (let ix = a; ix <= b; ix++) for (let iy = c; iy <= d; iy++) f(Hash.key(ix, iy));
  }
  add(id: number, x0: number, y0: number, x1: number, y1: number) {
    this.span(x0, y0, x1, y1, (k) => {
      const l = this.m.get(k);
      if (!l) this.m.set(k, [id]);
      else if (l[l.length - 1] !== id) l.push(id);
    });
  }
  remove(id: number, x0: number, y0: number, x1: number, y1: number) {
    this.span(x0, y0, x1, y1, (k) => {
      const l = this.m.get(k);
      if (!l) return;
      const i = l.indexOf(id);
      if (i >= 0) l.splice(i, 1);
    });
  }
  query(x0: number, y0: number, x1: number, y1: number, out: Set<number>) {
    this.span(x0, y0, x1, y1, (k) => {
      const l = this.m.get(k);
      if (l) for (const id of l) out.add(id);
    });
    return out;
  }
  clear() {
    this.m.clear();
  }
}

/** A rotated rectangle's corners in metres around (0,0) = its centre. */
function corners(w: number, d: number, ang: number): number[] {
  const ux = Math.cos(ang), uy = Math.sin(ang), vx = -uy, vy = ux;
  const a = w / 2, b = d / 2;
  return [-a * ux - b * vx, -a * uy - b * vy, a * ux - b * vx, a * uy - b * vy, a * ux + b * vx, a * uy + b * vy, -a * ux + b * vx, -a * uy + b * vy];
}

/** Do two convex polygons (flat [x,y,...] in metres) overlap? */
function sat(p: number[], q: number[]): boolean {
  for (const poly of [p, q]) {
    const n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = -(poly[j * 2 + 1] - poly[i * 2 + 1]), ay = poly[j * 2] - poly[i * 2];
      if (!ax && !ay) continue;
      let pmin = Infinity, pmax = -Infinity, qmin = Infinity, qmax = -Infinity;
      for (let k = 0; k < p.length; k += 2) {
        const v = p[k] * ax + p[k + 1] * ay;
        if (v < pmin) pmin = v;
        if (v > pmax) pmax = v;
      }
      for (let k = 0; k < q.length; k += 2) {
        const v = q[k] * ax + q[k + 1] * ay;
        if (v < qmin) qmin = v;
        if (v > qmax) qmax = v;
      }
      if (pmax <= qmin || qmax <= pmin) return false;
    }
  }
  return true;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): { d: number; t: number } {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx - px, y = ay + t * dy - py;
  return { d: Math.sqrt(x * x + y * y), t };
}

const angDiff = (a: number, b: number) => {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return Math.abs(d);
};

export class Land {
  terrain = new Terrain();
  towns: Town[] = [];
  lots = new Map<number, Lot>();
  ways = new Map<number, Way>();
  nx: number[] = [];
  ny: number[] = [];
  slots: Slot[] = [];
  stubs: Stub[] = [];
  ends: End[] = [];
  fields = new Map<number, Field>();
  /** Country of the place the world began (for the price and wage level). */
  code = '';
  private seq = { way: 1, lot: 1, field: 1 };
  private lotH = new Hash();
  private wayH = new Hash();
  private slotH = new Hash();
  private fieldH = new Hash();
  private byRegion = new Map<number, Set<number>>();
  private waysByRegion = new Map<number, Set<number>>();
  private fieldsByRegion = new Map<number, Set<number>>();
  /** The town each map cell belongs to (the first to build there). */
  regionTown = new Map<number, number>();
  /** Map cells whose drawing is out of date; streets changed since the graph was built. */
  private dirtyRender = new Set<number>();
  private roadsDirty = false;
  private tileDirty = false;
  private lastRoads = 0;
  private lastSites = 0;
  private lastSiteDay = -1;
  private waiting: { lng: number; lat: number; since: number; run: () => void }[] = [];

  constructor(private sim: Sim) {}

  private get rng() {
    return this.sim.rng;
  }
  private get today() {
    return this.sim.clock.day;
  }

  // =====================================================================
  // Geometry helpers
  // =====================================================================

  private node(x: number, y: number) {
    this.nx.push(x);
    this.ny.push(y);
    return this.nx.length - 1;
  }

  private lotPoly(l: { x: number; y: number; w: number; d: number; ang: number }, ox: number, oy: number, pad = 0): number[] {
    const kx = kxAt(oy);
    const c = corners(l.w + pad * 2, l.d + pad * 2, l.ang);
    const cx = (l.x - ox) * kx, cy = (l.y - oy) * KY;
    for (let i = 0; i < 8; i += 2) {
      c[i] += cx;
      c[i + 1] += cy;
    }
    return c;
  }

  private lotBox(l: { x: number; y: number; w: number; d: number }): BBox {
    const rr = Math.hypot(l.w, l.d) / 2 + 1;
    const kx = kxAt(l.y);
    return [l.x - rr / kx, l.y - rr / KY, l.x + rr / kx, l.y + rr / KY];
  }

  /** Is the point within pad metres of a building? */
  private lotAt(x: number, y: number, pad: number): boolean {
    const kx = kxAt(y);
    const ids = this.lotH.query(x - 60 / kx, y - 60 / KY, x + 60 / kx, y + 60 / KY, new Set());
    for (const id of ids) {
      const l = this.lots.get(id)!;
      const ux = Math.cos(l.ang), uy = Math.sin(l.ang);
      const dx = (x - l.x) * kx, dy = (y - l.y) * KY;
      const u = dx * ux + dy * uy, v = -dx * uy + dy * ux;
      if (Math.abs(u) < l.w / 2 + pad && Math.abs(v) < l.d / 2 + pad) return true;
    }
    return false;
  }

  /** The nearest street segment within maxM metres (skipping some ways). */
  private nearestSeg(x: number, y: number, maxM: number, skip?: Set<number>) {
    const kx = kxAt(y);
    const ids = this.wayH.query(x - maxM / kx, y - maxM / KY, x + maxM / kx, y + maxM / KY, new Set());
    let best: { way: number; k: number; d: number; px: number; py: number; t: number } | null = null;
    for (const id of ids) {
      if (skip?.has(id)) continue;
      const w = this.ways.get(id)!;
      for (let k = 0; k < w.nodes.length - 1; k++) {
        const a = w.nodes[k], b = w.nodes[k + 1];
        const ax = (this.nx[a] - x) * kx, ay = (this.ny[a] - y) * KY, bx = (this.nx[b] - x) * kx, by = (this.ny[b] - y) * KY;
        if (Math.min(ax, bx) > maxM || Math.max(ax, bx) < -maxM || Math.min(ay, by) > maxM || Math.max(ay, by) < -maxM) continue;
        const s = segDist(0, 0, ax, ay, bx, by);
        if (s.d < maxM && (!best || s.d < best.d)) {
          best = { way: id, k, d: s.d, t: s.t, px: x + (ax + (bx - ax) * s.t) / kx, py: y + (ay + (by - ay) * s.t) / KY };
        }
      }
    }
    return best;
  }

  /** Does a rectangle (metres around ox,oy) touch any street (with its width)? */
  private rectHitsStreet(poly: number[], ox: number, oy: number, reach: number): boolean {
    const kx = kxAt(oy);
    const ids = this.wayH.query(ox - reach / kx, oy - reach / KY, ox + reach / kx, oy + reach / KY, new Set());
    for (const id of ids) {
      const w = this.ways.get(id)!;
      const hw = HALF[w.cls] + 0.5;
      for (let k = 0; k < w.nodes.length - 1; k++) {
        const a = w.nodes[k], b = w.nodes[k + 1];
        const ax = (this.nx[a] - ox) * kx, ay = (this.ny[a] - oy) * KY, bx = (this.nx[b] - ox) * kx, by = (this.ny[b] - oy) * KY;
        if (Math.min(ax, bx) > reach || Math.max(ax, bx) < -reach || Math.min(ay, by) > reach || Math.max(ay, by) < -reach) continue;
        // The street as a thin rectangle.
        const L = Math.hypot(bx - ax, by - ay) || 1;
        const tx = (bx - ax) / L, ty = (by - ay) / L, nx = -ty * hw, ny = tx * hw;
        if (sat(poly, [ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny])) return true;
      }
    }
    return false;
  }

  private cellsOf(x0: number, y0: number, x1: number, y1: number): number[] {
    return this.sim.regions.grid.cellsIn([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], 400);
  }

  // =====================================================================
  // Streets
  // =====================================================================

  private addWay(cls: number, nodes: number[], town: number, opts: { slots: boolean; stubs: boolean; slotWithin?: { x: number; y: number; m: number } }): number {
    const id = this.seq.way++;
    const w: Way = { id, cls, town, nodes };
    this.ways.set(id, w);
    this.indexWay(w);
    if (opts.slots) this.genSlots(w, opts.slotWithin);
    if (opts.stubs) this.genStubs(w);
    // Fields the new street runs through are given up.
    for (let k = 0; k < nodes.length - 1; k++) this.clearFieldsAlong(nodes[k], nodes[k + 1]);
    this.roadsDirty = true;
    this.tileDirty = true;
    return id;
  }

  private indexWay(w: Way) {
    for (let k = 0; k < w.nodes.length - 1; k++) {
      const a = w.nodes[k], b = w.nodes[k + 1];
      const x0 = Math.min(this.nx[a], this.nx[b]), x1 = Math.max(this.nx[a], this.nx[b]);
      const y0 = Math.min(this.ny[a], this.ny[b]), y1 = Math.max(this.ny[a], this.ny[b]);
      this.wayH.add(w.id, x0, y0, x1, y1);
      for (const c of this.cellsOf(x0, y0, x1, y1)) {
        let s = this.waysByRegion.get(c);
        if (!s) this.waysByRegion.set(c, (s = new Set()));
        s.add(w.id);
        this.dirtyRender.add(c);
      }
    }
  }

  /** Building plots along both sides of a street, every 14 m. */
  private genSlots(w: Way, within?: { x: number; y: number; m: number }) {
    const hw = HALF[w.cls];
    const stubNodes = new Set<number>();
    for (const s of this.stubs) if (!s.used && w.nodes.includes(s.node)) stubNodes.add(s.node);
    const town = this.towns[w.town];
    for (let k = 0; k < w.nodes.length - 1; k++) {
      const a = w.nodes[k], b = w.nodes[k + 1];
      const ax = this.nx[a], ay = this.ny[a];
      const kx = kxAt(ay);
      const dx = (this.nx[b] - ax) * kx, dy = (this.ny[b] - ay) * KY;
      const Lm = Math.hypot(dx, dy);
      if (Lm < 12) continue;
      const tx = dx / Lm, ty = dy / Lm;
      const ang = Math.atan2(ty, tx);
      for (let s = 8; s <= Lm - 6; s += 14) {
        const px = ax + (tx * s) / kx, py = ay + (ty * s) / KY;
        if (within && fastDist(px, py, within.x, within.y) > within.m) continue;
        // Keep the corners and the side-street openings free.
        let near = false;
        for (const n of [a, b]) if ((n === a ? s : Lm - s) < 9 && (stubNodes.has(n) || n === w.nodes[0] || n === w.nodes[w.nodes.length - 1])) near = true;
        for (const n of stubNodes) if (fastDist(px, py, this.nx[n], this.ny[n]) < 11) near = true;
        if (near) continue;
        for (const side of [1, -1]) {
          const nxm = -ty * side, nym = tx * side;
          const fx = px + (nxm * (hw + 1)) / kx, fy = py + (nym * (hw + 1)) / KY;
          if (!this.terrain.buildable(fx, fy)) continue;
          const slot: Slot = { x: fx, y: fy, nx: nxm, ny: nym, ang, town: w.town, used: false };
          const i = this.slots.push(slot) - 1;
          this.slotH.add(i, fx, fy, fx, fy);
          town.slots.push(i);
        }
      }
    }
  }

  /** Places where a side street can branch off, every 80-120 m, on one side or both. */
  private genStubs(w: Way) {
    const town = this.towns[w.town];
    let next = 2 + this.rng.int(2);
    let side = this.rng.chance(0.5) ? 1 : -1;
    for (let k = 1; k < w.nodes.length - 1; k++) {
      if (--next > 0) continue;
      next = 2 + this.rng.int(2);
      const n = w.nodes[k], p = w.nodes[k - 1];
      const ang = Math.atan2((this.ny[n] - this.ny[p]) * KY, (this.nx[n] - this.nx[p]) * kxAt(this.ny[n]));
      const both = this.rng.chance(0.4);
      for (const sd of both ? [1, -1] : [side]) town.stubs.push(this.stubs.push({ node: n, ang: ang + (sd * Math.PI) / 2, town: w.town, used: false }) - 1);
      side = -side;
    }
    // Slots near the new openings go.
    for (const s of this.stubs) if (!s.used && w.nodes.includes(s.node)) this.useSlotsNear(this.nx[s.node], this.ny[s.node], 11);
  }

  private useSlotsNear(x: number, y: number, m: number) {
    const kx = kxAt(y);
    for (const i of this.slotH.query(x - m / kx, y - m / KY, x + m / kx, y + m / KY, new Set())) {
      const s = this.slots[i];
      if (!s.used && fastDist(x, y, s.x, s.y) < m) s.used = true;
    }
  }

  /**
   * Lay a street from node n0 heading `ang` for up to len metres: it stops short of buildings, water,
   * steep ground and streets running alongside, and joins a street it runs into. Returns the way, or -1.
   */
  private walk(town: Town, n0: number, ang: number, len: number, cls: number): number {
    const kx = kxAt(this.ny[n0]);
    const skip = new Set<number>();
    for (const w of this.ways.values()) if (w.nodes.includes(n0)) skip.add(w.id);
    const hw = HALF[cls];
    const STEP = 5;
    const pts: [number, number][] = [];
    let x = this.nx[n0], y = this.ny[n0], a = ang, gone = 0, since = 0, join = -1;
    while (gone < len) {
      const px = x + (Math.cos(a) * STEP) / kx, py = y + (Math.sin(a) * STEP) / KY;
      if (!this.terrain.buildable(px, py)) break;
      if (this.lotAt(px, py, hw + 1)) break;
      const near = this.nearestSeg(px, py, 26, gone < 25 ? skip : undefined);
      if (near) {
        if (near.d < 4 && gone >= 15) {
          join = this.joinAt(near);
          break;
        }
        const toward = Math.atan2((near.py - py) * KY, (near.px - px) * kx);
        if (angDiff(toward, a) > Math.PI / 3 && gone >= 25) break;
      }
      x = px;
      y = py;
      gone += STEP;
      since += STEP;
      if (since >= 40) {
        pts.push([x, y]);
        since = 0;
        a += this.rng.range(-0.03, 0.03);
      }
    }
    if (join < 0 && since >= 10) pts.push([x, y]);
    if (join < 0 && gone < 40) return -1;
    const nodes = [n0];
    for (const [px, py] of pts) nodes.push(this.node(px, py));
    if (join >= 0) nodes.push(join);
    if (nodes.length < 2) return -1;
    const id = this.addWay(cls, nodes, town.id, { slots: true, stubs: true });
    if (join < 0) {
      const last = nodes[nodes.length - 1], prev = nodes[nodes.length - 2];
      const ea = Math.atan2((this.ny[last] - this.ny[prev]) * KY, (this.nx[last] - this.nx[prev]) * kx);
      town.ends.push(this.ends.push({ node: last, ang: ea, cls, town: town.id, way: id, used: false }) - 1);
    }
    return id;
  }

  /** A node on a street at a nearest-point hit (an existing one if close, else a new one spliced in). */
  private joinAt(h: { way: number; k: number; px: number; py: number; t: number }): number {
    const w = this.ways.get(h.way)!;
    const a = w.nodes[h.k], b = w.nodes[h.k + 1];
    if (fastDist(h.px, h.py, this.nx[a], this.ny[a]) < 8) return a;
    if (fastDist(h.px, h.py, this.nx[b], this.ny[b]) < 8) return b;
    const n = this.node(h.px, h.py);
    w.nodes.splice(h.k + 1, 0, n);
    this.useSlotsNear(h.px, h.py, 10);
    this.roadsDirty = true;
    return n;
  }

  /** A road between two towns: a gentle curve with a node every ~200 m, round water if it can. */
  private connect(town: Town, from: number, to: number): boolean {
    const ax = this.nx[from], ay = this.ny[from], bx = this.nx[to], by = this.ny[to];
    const kx = kxAt(ay);
    const Lm = Math.hypot((bx - ax) * kx, (by - ay) * KY);
    if (Lm < 50) return false;
    const tryBend = (bend: number): [number, number][] | null => {
      const mx = (ax + bx) / 2 + ((-(by - ay) * KY) / Lm) * bend * Lm / kx;
      const my = (ay + by) / 2 + (((bx - ax) * kx) / Lm) * bend * Lm / KY;
      const n = Math.max(2, Math.ceil(Lm / 200));
      const pts: [number, number][] = [];
      for (let i = 1; i < n; i++) {
        const t = i / n;
        const x = (1 - t) * (1 - t) * ax + 2 * (1 - t) * t * mx + t * t * bx;
        const y = (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * my + t * t * by;
        pts.push([x, y]);
      }
      // Check the ground every ~50 m.
      const all: [number, number][] = [[ax, ay], ...pts, [bx, by]];
      for (let i = 0; i < all.length - 1; i++) {
        const [x0, y0] = all[i], [x1, y1] = all[i + 1];
        for (let s = 0; s <= 4; s++) {
          const x = x0 + ((x1 - x0) * s) / 4, y = y0 + ((y1 - y0) * s) / 4;
          if (!this.terrain.buildable(x, y)) return null;
        }
      }
      return pts;
    };
    const base = this.rng.range(-0.06, 0.06);
    let pts: [number, number][] | null = null;
    for (const b of [base, base + 0.18, base - 0.18, base + 0.32, base - 0.32]) if ((pts = tryBend(b))) break;
    if (!pts) return false;
    const nodes = [from, ...pts.map(([x, y]) => this.node(x, y)), to];
    this.addWay(CLS.SECONDARY, nodes, town.id, { slots: true, stubs: false, slotWithin: { x: town.x, y: town.y, m: 700 } });
    return true;
  }

  // =====================================================================
  // Towns
  // =====================================================================

  /** The nearest town within maxM metres of a point. */
  townNear(x: number, y: number, maxM: number): Town | null {
    let best: Town | null = null, bd = maxM;
    for (const t of this.towns) {
      const d = fastDist(x, y, t.x, t.y);
      if (d < bd) {
        bd = d;
        best = t;
      }
    }
    return best;
  }

  /** Can a town be founded here: dry, buildable ground with a little room around it? */
  canFound(x: number, y: number): boolean {
    if (this.terrain.water(x, y) || !this.terrain.buildable(x, y)) return false;
    const kx = kxAt(y);
    let ok = 0;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      if (this.terrain.buildable(x + (Math.cos(a) * 120) / kx, y + (Math.sin(a) * 120) / KY)) ok++;
    }
    return ok >= 5;
  }

  /** Found a town: its name, a main street through the spot, and a road to the nearest town. */
  found(x: number, y: number, founder: Person | null, parent: Town | null, poolHint?: string): Town | null {
    if (!this.canFound(x, y)) return null;
    this.terrain.want(x, y, 6);
    const rng = this.rng;
    const reg = this.sim.reg;
    const surname = founder ? reg.strings[reg.last[founder.id]] : '';
    const first = founder ? reg.strings[reg.first[founder.id]] : '';
    const pool = (surname ? poolOf(surname)?.id : undefined) ?? poolHint ?? 'us';
    const taken = new Set(this.towns.map((t) => t.name.toLowerCase()));
    const name = townName(rng, pool, surname, first, parent?.name ?? null, (n) => taken.has(n.toLowerCase()));
    const town: Town = {
      id: this.towns.length, name, x, y, founded: this.today, founder: founder?.id ?? -1, parent: parent?.id ?? -1, pool, centre: -1,
      pop: 0, hh: 0, homeless: 0, kids: 0, adults: 0, homes: 0, jobs: 0, seats: 0,
      sj: new Array(14).fill(0), n: new Array(N_LT).fill(0), slots: [], stubs: [], ends: [],
    };
    this.towns.push(town);
    town.centre = this.node(x, y);
    const ang = rng.next() * Math.PI;
    let made = 0;
    for (const a of [ang, ang + Math.PI]) if (this.walk(town, town.centre, a, rng.range(130, 180), CLS.TERTIARY) >= 0) made++;
    if (!made) {
      // Nowhere to lay a street: try other directions before giving up.
      for (let i = 0; i < 6 && !made; i++) if (this.walk(town, town.centre, rng.next() * TAU, 120, CLS.TERTIARY) >= 0) made++;
    }
    // The road to the nearest town (within 40 km), joining its streets at their nearest point.
    let near: Town | null = null, nd = 40000;
    for (const t of this.towns) {
      if (t === town) continue;
      const d = fastDist(x, y, t.x, t.y);
      if (d < nd) {
        nd = d;
        near = t;
      }
    }
    if (near) {
      let target = near.centre, td = Infinity;
      for (const w of this.ways.values()) {
        if (w.town !== near.id || w.cls === CLS.SECONDARY) continue;
        for (const n of w.nodes) {
          const d = fastDist(x, y, this.nx[n], this.ny[n]);
          if (d < td) {
            td = d;
            target = n;
          }
        }
      }
      this.connect(town, town.centre, target);
    }
    this.claim(this.sim.regions.grid.idOf(x, y), town, true);
    return town;
  }

  /** A map cell where a town builds: it takes the town's name (the centre's cell, its place too). */
  private claim(rid: number, town: Town, centre = false) {
    const r = this.sim.regions.getOrCreate(rid);
    if (!this.regionTown.has(rid)) {
      this.regionTown.set(rid, town.id);
      r.town = town.name;
      r.townKey = undefined;
    }
    if (centre) {
      r.placeName = town.name;
      r.placeLng = town.x;
      r.placeLat = town.y;
      r.placePop = Math.max(1, town.pop);
      r.town = town.name;
      r.townKey = undefined;
      this.regionTown.set(rid, town.id);
    }
  }

  /** The founder's story and the chronicle. */
  noteFounder(town: Town, p: Person) {
    town.founder = p.id;
    const sim = this.sim;
    sim.reg.event(p.id, this.today, EV.SETTLED, sim.reg.str(town.name));
    const from = town.parent >= 0 ? this.towns[town.parent] : null;
    sim.chron([p.id, ` founds ${town.name}${from ? `, ${(fastDist(town.x, town.y, from.x, from.y) / 1000).toFixed(0)} km from ${from.name}` : ''}`], sim.isFav(p.id), this.towns.length <= 1);
  }

  // =====================================================================
  // Building
  // =====================================================================

  private homeType(P: number): number {
    const u = this.rng.next();
    if (P < 400) return u < 0.9 ? LT.HOUSE : LT.TERRACE;
    if (P < 3000) return u < 0.68 ? LT.HOUSE : u < 0.94 ? LT.TERRACE : LT.APART;
    if (P < 30000) return u < 0.45 ? LT.HOUSE : u < 0.7 ? LT.TERRACE : u < 0.97 ? LT.APART : LT.TOWER;
    return u < 0.28 ? LT.HOUSE : u < 0.46 ? LT.TERRACE : u < 0.86 ? LT.APART : LT.TOWER;
  }

  /** Where a building of type t would rather stand: score a free plot. */
  private score(t: number, s: Slot, town: Town, R: number): number {
    const rel = fastDist(s.x, s.y, town.x, town.y) / R;
    const noise = this.rng.next() * 0.5;
    if (t === LT.FARM) return Math.min(rel, 3) + noise;
    if (EDGE.has(t)) return -Math.abs(rel - 1.1) + noise;
    if (t === LT.TOWER) return -rel * 3 + noise;
    if (t === LT.APART) return -rel * 1.6 + noise;
    if (PUBLIC.has(t)) return -rel * 2 + noise;
    if (t === LT.TERRACE) return -Math.abs(rel - 0.45) + noise;
    if (t === LT.SCHOOL || t === LT.PARK) return -Math.abs(rel - 0.5) + noise;
    return -Math.abs(rel - 0.7) * 0.8 + noise * 1.6;
  }

  private radius(town: Town) {
    return 120 + 11 * Math.sqrt(Math.max(town.pop, town.hh * 2.4, 1));
  }

  /** Put up one building of type t in a town: true if it found a plot. */
  private build(town: Town, t: number): boolean {
    const spec = SPECS[t];
    const rng = this.rng;
    const R = this.radius(town);
    const cand: { s: Slot; i: number; v: number }[] = [];
    const list = town.slots;
    for (let k = 0; k < 40 && list.length && cand.length < 24; k++) {
      const j = rng.int(list.length);
      const i = list[j];
      const s = this.slots[i];
      if (s.used) {
        list[j] = list[list.length - 1];
        list.pop();
        continue;
      }
      cand.push({ s, i, v: this.score(t, s, town, R) });
    }
    if (!cand.length) return false;
    cand.sort((a, b) => b.v - a.v);
    for (let k = 0; k < Math.min(8, cand.length); k++) {
      for (let shrink = 0; shrink < 2; shrink++) {
        const f = shrink ? 0.75 : 1;
        const w = rng.range(spec.w[0], spec.w[1]) * f, d = rng.range(spec.d[0], spec.d[1]) * f;
        if (this.fit(town, t, cand[k].s, w, d)) return true;
      }
    }
    return false;
  }

  private fit(town: Town, t: number, s: Slot, w: number, d: number): boolean {
    const spec = SPECS[t];
    const kx = kxAt(s.y);
    const off = spec.set + d / 2;
    const cx = s.x + (s.nx * off) / kx, cy = s.y + (s.ny * off) / KY;
    const lot = { x: cx, y: cy, w, d, ang: s.ang };
    // Dry, gentle ground under the whole building.
    const poly = this.lotPoly(lot, cx, cy);
    for (let i = 0; i < 8; i += 2) if (!this.terrain.buildable(cx + poly[i] / kx, cy + poly[i + 1] / KY)) return false;
    if (!this.terrain.buildable(cx, cy)) return false;
    // Clear of other buildings (a gap of a metre or two) and of streets.
    const box = this.lotBox(lot);
    const padded = this.lotPoly(lot, cx, cy, 0.8);
    for (const id of this.lotH.query(box[0] - 0.0004, box[1] - 0.0003, box[2] + 0.0004, box[3] + 0.0003, new Set())) {
      const o = this.lots.get(id)!;
      if (sat(padded, this.lotPoly(o, cx, cy, 0.8))) return false;
    }
    if (this.rectHitsStreet(poly, cx, cy, Math.hypot(w, d) / 2 + 12)) return false;
    // Stubs keep their openings.
    for (const i of town.stubs) {
      const st = this.stubs[i];
      if (st.used) continue;
      const n = st.node;
      const ex = this.nx[n] + (Math.cos(st.ang) * 40) / kxAt(this.ny[n]), ey = this.ny[n] + (Math.sin(st.ang) * 40) / KY;
      if (fastDist(cx, cy, this.nx[n], this.ny[n]) > 120) continue;
      const ax = (this.nx[n] - cx) * kx, ay = (this.ny[n] - cy) * KY, bx = (ex - cx) * kx, by = (ey - cy) * KY;
      const Lm = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / Lm) * 5, ny = ((bx - ax) / Lm) * 5;
      if (sat(poly, [ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny])) return false;
    }
    this.addLot(town, t, cx, cy, w, d, s.ang);
    return true;
  }

  private addLot(town: Town, t: number, x: number, y: number, w: number, d: number, ang: number): Lot {
    const spec = SPECS[t];
    const rng = this.rng;
    const fl = Math.round(rng.range(spec.fl[0], spec.fl[1] + 0.999) - 0.5);
    const fa = w * d;
    const flo = Math.max(1, fl);
    const lot: Lot = {
      id: this.seq.lot++, town: town.id, x, y, w, d, ang, t, fl,
      start: this.today, done: this.today + Math.round(rng.range(spec.days[0], spec.days[1])),
      homes: spec.homes ? Math.max(1, spec.homes(fa, flo, w)) : 0,
      jobs: spec.jobs ? Math.max(1, Math.min(4000, spec.jobs(fa, flo))) : 0,
      seats: spec.seats ? Math.min(2500, spec.seats(fa, flo)) : 0,
      col: rng.int(spec.col.length),
    };
    lot.name = this.lotName(town, t);
    this.lots.set(lot.id, lot);
    this.indexLot(lot);
    // Plots it covers are taken; fields it stands on are given up.
    const kx = kxAt(y);
    const ux = Math.cos(ang), uy = Math.sin(ang);
    const box = this.lotBox(lot);
    for (const i of this.slotH.query(box[0] - 0.0002, box[1] - 0.0002, box[2] + 0.0002, box[3] + 0.0002, new Set())) {
      const s = this.slots[i];
      if (s.used) continue;
      const dx = (s.x - x) * kx, dy = (s.y - y) * KY;
      const u = dx * ux + dy * uy, v = -dx * uy + dy * ux;
      if (Math.abs(u) < w / 2 + 6 && Math.abs(v) < d / 2 + spec.set + 6) s.used = true;
    }
    this.clearFields(lot);
    this.count(town, lot, 1);
    if (t === LT.FARM) this.addField(lot);
    this.attach(lot);
    return lot;
  }

  private indexLot(lot: Lot) {
    const b = this.lotBox(lot);
    this.lotH.add(lot.id, b[0], b[1], b[2], b[3]);
    const rid = this.sim.regions.grid.idOf(lot.x, lot.y);
    let s = this.byRegion.get(rid);
    if (!s) this.byRegion.set(rid, (s = new Set()));
    s.add(lot.id);
    this.dirtyRender.add(rid);
  }

  private count(town: Town, lot: Lot, sign: number) {
    town.homes += sign * lot.homes;
    town.jobs += sign * lot.jobs;
    town.seats += sign * lot.seats;
    town.sj[SPECS[lot.t].sector] += sign * lot.jobs;
    town.n[lot.t] += sign;
  }

  private lotName(town: Town, t: number): string | undefined {
    const n = town.n[t];
    const nth = n ? ` ${['', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][Math.min(n, 7)]}`.trimEnd() : '';
    switch (t) {
      case LT.HALL: return n ? undefined : `${town.name} Town Hall`;
      case LT.SCHOOL: return `${town.name} School${n ? ` No. ${n + 1}` : ''}`;
      case LT.CLINIC: return `${town.name} Health Centre${nth}`;
      case LT.HOSPITAL: return `${town.name} ${n ? 'Hospital' + nth : 'General Hospital'}`;
      case LT.UNI: return n ? `${town.name} Institute of Technology` : `University of ${town.name}`;
      case LT.CULTURE: return [`${town.name} Library`, `${town.name} Theatre`, `${town.name} Museum`, `${town.name} Sports Centre`, `${town.name} Concert Hall`][n % 5];
      case LT.PARK: {
        const f = town.founder >= 0 && n === 0 ? this.sim.reg.known(town.founder) ? this.sim.reg.strings[this.sim.reg.last[town.founder]] : '' : '';
        return f ? `${f} Park` : n ? `${['North', 'South', 'East', 'West', 'River', 'Hill', 'Mill', 'Oak'][n % 8]} Park` : `${town.name} Park`;
      }
      case LT.DEPOT: return `${town.name} ${n ? 'Bus Garage' : 'Station'}`;
      case LT.FARM: {
        const rid = this.sim.regions.grid.idOf(town.x, town.y);
        const pool = pickPool(this.rng, this.sim.nameMix(this.sim.regions.getOrCreate(rid)));
        return `${familyName(this.rng, pool)} ${this.rng.pick(['Farm', 'Farm', 'Farm', 'Ranch', 'Homestead', 'Orchard', 'Dairy'])}`;
      }
      default: return undefined;
    }
  }

  // ---- fields ----

  private addField(farm: Lot) {
    const rng = this.rng;
    const kx = kxAt(farm.y);
    // Behind the farmhouse, away from the street.
    const vx = -Math.sin(farm.ang), vy = Math.cos(farm.ang);
    for (let k = 0; k < 4; k++) {
      const fw = rng.range(100, 260) * (k > 1 ? 0.6 : 1), fd = rng.range(90, 220) * (k > 1 ? 0.6 : 1);
      const off = farm.d / 2 + 6 + fd / 2;
      const f: Field = { id: 0, lot: farm.id, x: farm.x + (vx * off) / kx, y: farm.y + (vy * off) / KY, w: fw, d: fd, ang: farm.ang, col: rng.int(FIELD_COLS.length) };
      const poly = this.lotPoly(f, f.x, f.y);
      let ok = true;
      for (let i = 0; i < 8 && ok; i += 2) if (!this.terrain.buildable(f.x + poly[i] / kx, f.y + poly[i + 1] / KY)) ok = false;
      if (!ok) continue;
      const box = this.lotBox(f);
      for (const id of this.lotH.query(box[0], box[1], box[2], box[3], new Set())) if (sat(poly, this.lotPoly(this.lots.get(id)!, f.x, f.y))) ok = false;
      for (const id of this.fieldH.query(box[0], box[1], box[2], box[3], new Set())) if (ok && sat(poly, this.lotPoly(this.fields.get(id)!, f.x, f.y))) ok = false;
      if (!ok || this.rectHitsStreet(poly, f.x, f.y, Math.hypot(fw, fd) / 2 + 10)) continue;
      f.id = this.seq.field++;
      this.putField(f);
      return;
    }
  }

  private putField(f: Field) {
    this.fields.set(f.id, f);
    const box = this.lotBox(f);
    this.fieldH.add(f.id, box[0], box[1], box[2], box[3]);
    const rid = this.sim.regions.grid.idOf(f.x, f.y);
    let s = this.fieldsByRegion.get(rid);
    if (!s) this.fieldsByRegion.set(rid, (s = new Set()));
    s.add(f.id);
    this.dirtyRender.add(rid);
  }

  private dropField(f: Field) {
    this.fields.delete(f.id);
    const box = this.lotBox(f);
    this.fieldH.remove(f.id, box[0], box[1], box[2], box[3]);
    const rid = this.sim.regions.grid.idOf(f.x, f.y);
    this.fieldsByRegion.get(rid)?.delete(f.id);
    this.dirtyRender.add(rid);
  }

  private clearFields(l: { x: number; y: number; w: number; d: number; ang: number }) {
    const box = this.lotBox(l);
    const poly = this.lotPoly(l, l.x, l.y, 2);
    for (const id of this.fieldH.query(box[0], box[1], box[2], box[3], new Set())) {
      const f = this.fields.get(id)!;
      if (sat(poly, this.lotPoly(f, l.x, l.y))) this.dropField(f);
    }
  }

  private clearFieldsAlong(a: number, b: number) {
    const x0 = Math.min(this.nx[a], this.nx[b]), x1 = Math.max(this.nx[a], this.nx[b]);
    const y0 = Math.min(this.ny[a], this.ny[b]), y1 = Math.max(this.ny[a], this.ny[b]);
    const ids = this.fieldH.query(x0, y0, x1, y1, new Set());
    if (!ids.size) return;
    const ox = this.nx[a], oy = this.ny[a], kx = kxAt(oy);
    const bx = (this.nx[b] - ox) * kx, by = (this.ny[b] - oy) * KY;
    const Lm = Math.hypot(bx, by) || 1;
    const nx = (-by / Lm) * 6, ny = (bx / Lm) * 6;
    const seg = [nx, ny, bx + nx, by + ny, bx - nx, by - ny, -nx, -ny];
    for (const id of ids) {
      const f = this.fields.get(id)!;
      if (sat(seg, this.lotPoly(f, ox, oy))) this.dropField(f);
    }
  }

  // ---- growth ----

  /** Lay a new street in a town: off the side of one near the centre, else on from a street's end. */
  private grow(town: Town): boolean {
    const rng = this.rng;
    const R = this.radius(town);
    for (let tries = 0; tries < 8; tries++) {
      let best = -1, bv = -Infinity;
      for (let k = 0; k < 10 && town.stubs.length; k++) {
        const j = rng.int(town.stubs.length);
        const i = town.stubs[j];
        const s = this.stubs[i];
        if (s.used) {
          town.stubs[j] = town.stubs[town.stubs.length - 1];
          town.stubs.pop();
          continue;
        }
        const v = -fastDist(this.nx[s.node], this.ny[s.node], town.x, town.y) / R + rng.next() * 0.8;
        if (v > bv) {
          bv = v;
          best = i;
        }
      }
      if (best >= 0) {
        const s = this.stubs[best];
        s.used = true;
        const cls = town.pop > 3000 && rng.chance(0.15) ? CLS.TERTIARY : CLS.RESIDENTIAL;
        if (this.walk(town, s.node, s.ang + rng.range(-0.08, 0.08), rng.range(100, 200), cls) >= 0) return true;
        continue;
      }
      // No openings left: carry a street on from its end.
      const open = town.ends.filter((i) => !this.ends[i].used);
      if (!open.length) return false;
      const i = open[rng.int(open.length)];
      const e = this.ends[i];
      e.used = true;
      if (this.walk(town, e.node, e.ang + rng.range(-0.2, 0.2), rng.range(100, 220), e.cls) >= 0) return true;
    }
    return false;
  }

  // =====================================================================
  // Planning
  // =====================================================================

  /** What the town most needs next, or -1. */
  private need(town: Town, extra: { hh: number; adults: number; pop: number; kids: number }): number {
    const P = Math.max(1, town.pop + extra.pop);
    const hh = town.hh + extra.hh;
    const wantHomes = hh + town.homeless + Math.ceil(2 + 0.04 * hh);
    if (town.homes < wantHomes) return this.homeType(P);
    const n = town.n, sj = town.sj;
    if (sj[SECTOR.FARM] < Math.max(4, 0.015 * P)) return LT.FARM;
    if (P >= 40 && sj[SECTOR.GROCERY] < Math.max(4, 0.01 * P)) return LT.GROCER;
    const kids = town.kids + extra.kids;
    if (kids >= 12 && town.seats < 1.1 * kids) return LT.SCHOOL;
    if (P >= 200 && !n[LT.HALL]) return LT.HALL;
    if (P >= 300 && n[LT.CLINIC] < Math.floor(P / 5000) + 1) return LT.CLINIC;
    if (P >= 15000 && n[LT.HOSPITAL] < Math.floor(P / 80000) + 1) return LT.HOSPITAL;
    if (P >= 400 && n[LT.PARK] < Math.floor(P / 1500) + 1) return LT.PARK;
    if (P >= 1500 && n[LT.CULTURE] < Math.floor(P / 8000) + 1) return LT.CULTURE;
    if (P >= 2000 && n[LT.DEPOT] < Math.floor(P / 20000) + 1) return LT.DEPOT;
    if (P >= 25000 && n[LT.UNI] < Math.floor(P / 200000) + 1) return LT.UNI;
    if (P >= 3000 && sj[SECTOR.HOTEL] < 0.005 * P) return LT.HOTEL;
    const adults = town.adults + extra.adults;
    if (town.jobs < 0.92 * adults) return this.jobType(town, P);
    return -1;
  }

  private jobType(town: Town, P: number): number {
    const sj = town.sj;
    const want: [number, number, number][] = [
      [SECTOR.FOOD, P >= 80 ? 0.015 : 0, LT.CAFE],
      [SECTOR.RETAIL, P >= 50 ? 0.03 : 0, LT.SHOP],
      [SECTOR.OFFICE, P >= 600 ? 0.07 : 0, LT.OFFICE],
      [SECTOR.INDUSTRY, 0.07, P >= 1500 && this.rng.chance(0.45) ? LT.FACTORY : LT.WORKSHOP],
    ];
    let best: number = LT.WORKSHOP, bv = -Infinity;
    for (const [sec, share, t] of want) {
      if (!share) continue;
      const v = 1 - sj[sec] / (share * P) + this.rng.next() * 0.3;
      if (v > bv) {
        bv = v;
        best = t;
      }
    }
    return best;
  }

  /** Build up to `budget` things the town needs (growing streets when plots run out). */
  private develop(town: Town, budget: number, extra = { hh: 0, adults: 0, pop: 0, kids: 0 }) {
    let fails = 0;
    while (budget > 0 && fails < 6) {
      const t = this.need(town, extra);
      if (t < 0) break;
      if (this.build(town, t)) {
        budget--;
        fails = 0;
        continue;
      }
      // Nowhere to put it: a new street, then try again.
      if (!this.grow(town)) fails += 3;
      else fails++;
    }
  }

  /** Count each town's people and households. */
  private tally() {
    for (const t of this.towns) t.pop = t.hh = t.homeless = t.kids = t.adults = 0;
    const sim = this.sim;
    for (const p of sim.alive) {
      const ti = this.regionTown.get(p.regionId);
      if (ti == null) continue;
      const t = this.towns[ti];
      t.pop++;
      if (p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT') t.kids++;
      else if (p.lifeStage === 'ADULT' && !(p.health & 2) && !p.prisonUntil) t.adults++;
    }
    for (const hh of sim.households.values()) {
      if (hh.migrating || !hh.members.size) continue;
      let rid = hh.regionId;
      if (rid == null) {
        const lead = sim.persons.get(hh.members.values().next().value as number);
        if (!lead) continue;
        rid = lead.regionId;
      }
      const ti = this.regionTown.get(rid);
      if (ti == null) continue;
      const t = this.towns[ti];
      if (hh.regionId == null) t.homeless++;
      else t.hh++;
    }
    for (const t of this.towns) {
      const r = this.sim.regions.get(this.sim.regions.grid.idOf(t.x, t.y));
      if (r) r.placePop = Math.max(1, t.pop);
    }
  }

  /** Each day: towns plan once a month (each on its own day), and check the ground around them. */
  day(day: number) {
    const fast = this.sim.isFast();
    const every = fast ? 91 : 30;
    let due = false;
    for (const t of this.towns) if ((day + t.id * 7) % every === 0) due = true;
    if (!due) return;
    this.tally();
    for (const t of this.towns) {
      if ((day + t.id * 7) % every !== 0 || t.pop === 0) continue;
      this.terrain.want(t.x, t.y, this.radius(t) / 1000 + 2);
      const budget = Math.ceil((2 + Math.sqrt(t.pop) / 2) * (fast ? 3 : 1));
      this.develop(t, budget);
    }
  }

  // =====================================================================
  // Settling
  // =====================================================================

  /** Run fn once the ground at a point has been read (or after a few seconds without it). */
  whenReady(lng: number, lat: number, fn: () => void) {
    if (!this.terrain.can || this.terrain.known(lng, lat)) return fn();
    this.terrain.want(lng, lat, 4);
    this.waiting.push({ lng, lat, since: performance.now(), run: fn });
  }

  /**
   * n people arrive at a point: the town there (or a new one) builds homes, work and the basics for
   * them at once. Returns the town, and whether it's new; null on water or impossible ground.
   */
  settle(lng: number, lat: number, n: number): { town: Town; fresh: boolean } | null {
    let town = this.townNear(lng, lat, 2500);
    let fresh = false;
    if (!town) {
      town = this.found(lng, lat, null, null, this.poolAt(lng, lat));
      fresh = true;
    }
    if (!town) return null;
    this.tally();
    this.develop(town, 100000, { hh: n, adults: n, pop: n, kids: 0 });
    this.flush(true);
    return { town, fresh };
  }

  private poolAt(lng: number, lat: number): string {
    const mix = this.sim.nameMix(this.sim.regions.at(lng, lat));
    let best = mix[0];
    for (const m of mix) if (m.w > best.w) best = m;
    return best?.pool.id ?? 'us';
  }

  /** Every map cell a town has built in (to bring on screen at once). */
  townCells(town: Town): number[] {
    const out = new Set<number>([this.sim.regions.grid.idOf(town.x, town.y)]);
    for (const [rid, t] of this.regionTown) if (t === town.id) out.add(rid);
    return [...out];
  }

  /**
   * A household moving on founds a town of its own, 3-25 km away on open, dry ground at least
   * 2.5 km from any other: returns the cell to move to (homes and work are built for them).
   */
  foundFor(unit: Person[], from: Region): Region | null {
    const rng = this.rng;
    const lead = unit[0];
    const parent = this.regionTown.has(from.id) ? this.towns[this.regionTown.get(from.id)!] : this.townNear(from.placeLng, from.placeLat, 30000);
    const ox = parent?.x ?? from.placeLng, oy = parent?.y ?? from.placeLat;
    for (let k = 0; k < 12; k++) {
      const km = rng.range(3, 25), a = rng.next() * TAU;
      const x = ox + (Math.cos(a) * km * 1000) / kxAt(oy), y = oy + (Math.sin(a) * km * 1000) / KY;
      if (this.terrain.can && !this.terrain.known(x, y)) {
        this.terrain.want(x, y, 3);
        continue;
      }
      if (this.townNear(x, y, 2500)) continue;
      const town = this.found(x, y, lead, parent);
      if (!town) continue;
      const kids = unit.filter((p) => p.lifeStage === 'CHILD' || p.lifeStage === 'STUDENT').length;
      const adults = unit.filter((p) => p.lifeStage === 'ADULT').length;
      this.develop(town, 50, { hh: 1, adults, pop: unit.length, kids });
      this.noteFounder(town, lead);
      // The cell with the most room.
      let best: Region | null = null;
      for (const rid of this.townCells(town)) {
        const r = this.sim.regions.getOrCreate(rid);
        if (!best || r.vacancy > best.vacancy) best = r;
      }
      return best;
    }
    return null;
  }

  // =====================================================================
  // Feeding the sim and the map
  // =====================================================================

  /** Hand a new building to the sim: straight in if its cell is live, else onto the cell's totals. */
  private attach(lot: Lot) {
    const sim = this.sim;
    const rid = sim.regions.grid.idOf(lot.x, lot.y);
    this.claim(rid, this.towns[lot.town]);
    const r = sim.regions.getOrCreate(rid);
    if (r.state === 'ACTIVE' && r.detail) sim.attachBuilding(this.building(lot, rid));
    else {
      r.homeCap += lot.homes;
      r.jobCap += lot.jobs;
      r.schoolCap += lot.seats;
      r.capKnown = true;
      sim.regions.touchCapacity(r);
    }
  }

  private building(l: Lot, rid: number): Building {
    const s = SPECS[l.t];
    const fa = l.w * l.d;
    return new Building(l.id, rid, s.roles, s.kind, l.x, l.y, l.t === LT.UNI ? fa * Math.max(1, l.fl) : fa, l.homes, l.jobs, l.seats, l.name, s.sector);
  }

  /** A cell's streets as routable road data. */
  private roadData(ids: Iterable<number>): RoadData {
    const ws = [...ids].map((id) => this.ways.get(id)!).filter(Boolean);
    const nodeSet = new Set<number>();
    let nn = 0;
    for (const w of ws) {
      nn += w.nodes.length;
      for (const n of w.nodes) nodeSet.add(n);
    }
    const nodeIds = Float64Array.from(nodeSet);
    const nodeLng = new Float64Array(nodeIds.length), nodeLat = new Float64Array(nodeIds.length);
    nodeIds.forEach((n, i) => {
      nodeLng[i] = this.nx[n];
      nodeLat[i] = this.ny[n];
    });
    const wayNodeStart = new Uint32Array(ws.length + 1);
    const wayNodes = new Float64Array(nn);
    let o = 0;
    ws.forEach((w, i) => {
      wayNodeStart[i] = o;
      for (const n of w.nodes) wayNodes[o++] = n;
    });
    wayNodeStart[ws.length] = o;
    return {
      wayCount: ws.length,
      wayIds: Float64Array.from(ws.map((w) => w.id)),
      wayClass: Uint8Array.from(ws.map((w) => w.cls)),
      wayFlags: Uint8Array.from(ws.map(() => WAY.CAR | WAY.FOOT)),
      waySpeed: Float32Array.from(ws.map((w) => ((KMH[w.cls] ?? 30) / 3.6) * 0.85)),
      wayNodeStart, wayNodes, nodeIds, nodeLng, nodeLat,
    };
  }

  /** What the sim needs about a cell. */
  simPayload(r: Region): RegionSimPayload {
    const lots = [...(this.byRegion.get(r.id) ?? [])].map((id) => this.lots.get(id)!);
    const n = lots.length;
    const b = {
      count: n, ids: new Float64Array(n), cx: new Float64Array(n), cy: new Float64Array(n), area: new Float32Array(n),
      roles: new Uint8Array(n), kind: new Uint8Array(n), homeCap: new Uint16Array(n), jobCap: new Uint16Array(n), schoolCap: new Uint16Array(n),
      sector: new Uint8Array(n), names: {} as Record<number, string>,
    };
    lots.forEach((l, i) => {
      const s = SPECS[l.t];
      b.ids[i] = l.id;
      b.cx[i] = l.x;
      b.cy[i] = l.y;
      b.area[i] = l.t === LT.UNI ? l.w * l.d * Math.max(1, l.fl) : l.w * l.d;
      b.roles[i] = s.roles;
      b.kind[i] = s.kind;
      b.homeCap[i] = Math.min(65535, l.homes);
      b.jobCap[i] = Math.min(65535, l.jobs);
      b.schoolCap[i] = Math.min(65535, l.seats);
      b.sector[i] = s.sector;
      if (l.name) b.names[i] = l.name;
    });
    return { regionId: r.id, bbox: r.bbox, buildings: b, roads: this.roadData(this.waysByRegion.get(r.id) ?? []) };
  }

  /** How far along a building is, 0-1. */
  private progress(l: Lot, day: number) {
    return l.done <= l.start ? 1 : Math.max(0, Math.min(1, (day - l.start) / (l.done - l.start)));
  }

  private paved(w: Way) {
    const t = this.towns[w.town];
    return (t?.pop ?? 0) >= 250 || w.cls === CLS.SECONDARY && (t?.pop ?? 0) >= 120;
  }

  /** What to draw for a cell: buildings (with height and colour), streets and fields. */
  renderPayload(r: Region): RegionRenderPayload {
    const day = this.today;
    const lots = [...(this.byRegion.get(r.id) ?? [])].map((id) => this.lots.get(id)!);
    const n = lots.length;
    const bStart = new Uint32Array(n + 1), bCoords = new Float64Array(n * 10), bKind = new Uint8Array(n), bIds = new Float64Array(n);
    const bHeight = new Float32Array(n), bColor = new Uint8Array(n * 4), bSite = new Uint8Array(n);
    lots.forEach((l, i) => {
      const s = SPECS[l.t];
      bIds[i] = l.id;
      bKind[i] = s.kind;
      bStart[i] = i * 5;
      const c = this.lotPoly(l, l.x, l.y);
      const kx = kxAt(l.y);
      for (let k = 0; k < 5; k++) {
        bCoords[(i * 5 + k) * 2] = l.x + c[(k % 4) * 2] / kx;
        bCoords[(i * 5 + k) * 2 + 1] = l.y + c[(k % 4) * 2 + 1] / KY;
      }
      const p = this.progress(l, day);
      const full = l.t === LT.PARK ? 0.4 : l.fl * 3.2 + (l.t === LT.HOUSE || l.t === LT.FARM ? 2 : 1);
      const col = s.col[l.col % s.col.length];
      if (p < 1) {
        bSite[i] = 1;
        bHeight[i] = l.t === LT.PARK ? 0.2 : Math.max(0.6, full * p);
        bColor.set([206, 178, 122, 235], i * 4);
      } else {
        bHeight[i] = full;
        bColor.set([col[0], col[1], col[2], 255], i * 4);
      }
    });
    bStart[n] = n * 5;
    // Streets touching the cell.
    const ws = [...(this.waysByRegion.get(r.id) ?? [])].map((id) => this.ways.get(id)!);
    let nv = 0;
    for (const w of ws) nv += w.nodes.length;
    const roadStart = new Uint32Array(ws.length + 1), roadCoords = new Float64Array(nv * 2), roadClass = new Uint8Array(ws.length), roadColor = new Uint8Array(ws.length * 4);
    let o = 0;
    ws.forEach((w, i) => {
      roadStart[i] = o;
      roadClass[i] = w.cls;
      roadColor.set(this.paved(w) ? [74, 76, 82, 255] : [156, 132, 96, 255], i * 4);
      for (const nd of w.nodes) {
        roadCoords[o * 2] = this.nx[nd];
        roadCoords[o * 2 + 1] = this.ny[nd];
        o++;
      }
    });
    roadStart[ws.length] = o;
    // Fields.
    const fs = [...(this.fieldsByRegion.get(r.id) ?? [])].map((id) => this.fields.get(id)!);
    const gStart = new Uint32Array(fs.length + 1), gCoords = new Float64Array(fs.length * 10), gColor = new Uint8Array(fs.length * 4);
    fs.forEach((f, i) => {
      gStart[i] = i * 5;
      const c = this.lotPoly(f, f.x, f.y);
      const kx = kxAt(f.y);
      for (let k = 0; k < 5; k++) {
        gCoords[(i * 5 + k) * 2] = f.x + c[(k % 4) * 2] / kx;
        gCoords[(i * 5 + k) * 2 + 1] = f.y + c[(k % 4) * 2 + 1] / KY;
      }
      const col = FIELD_COLS[f.col];
      gColor.set([col[0], col[1], col[2], 170], i * 4);
    });
    gStart[fs.length] = fs.length * 5;
    return {
      regionId: r.id, bbox: r.bbox, bCount: n, bIds, bStart, bCoords, bKind,
      roadCount: ws.length, roadStart, roadCoords, roadClass,
      bHeight, bColor, bSite, roadColor, gCount: fs.length, gStart, gCoords, gColor,
    };
  }

  /** Bring a cell on screen: its buildings and streets go to the sim, its drawing to the map. */
  activate(r: Region) {
    this.sim.onRegionData(this.simPayload(r));
    if (r.detail) this.postRender(r);
  }

  private postRender(r: Region) {
    const p = this.renderPayload(r);
    this.sim.post({ type: 'regionRender', payload: p });
  }

  /** The road network between towns and every street, for the far-out map and long trips. */
  private postTile() {
    const all = [...this.ways.keys()];
    const main = all.filter((id) => this.ways.get(id)!.cls <= CLS.TERTIARY);
    const tile: TilePayload = {
      tileId: -1, bbox: [-180, -90, 180, 90], roads: this.roadData(main),
      places: { count: 0, lng: new Float64Array(0), lat: new Float64Array(0), pop: new Float64Array(0), type: [], names: [] },
    };
    this.sim.interCity.addTile(tile);
    const ws = all.map((id) => this.ways.get(id)!);
    let nv = 0;
    for (const w of ws) nv += w.nodes.length;
    const start = new Uint32Array(ws.length + 1), coords = new Float64Array(nv * 2), cls = new Uint8Array(ws.length);
    let o = 0;
    ws.forEach((w, i) => {
      start[i] = o;
      cls[i] = w.cls;
      for (const nd of w.nodes) {
        coords[o * 2] = this.nx[nd];
        coords[o * 2 + 1] = this.ny[nd];
        o++;
      }
    });
    start[ws.length] = o;
    const render: TileRenderPayload = { tileId: -1, count: ws.length, start, coords, cls };
    this.sim.post({ type: 'tileRender', payload: render });
  }

  /**
   * Called every tick: settlers waiting for the ground, new streets into the live street graph (a
   * few times a minute at most while skipping), changed cells redrawn, and building sites rising.
   */
  tick() {
    const now = performance.now();
    if (this.waiting.length) {
      const ready = this.waiting.filter((w) => this.terrain.known(w.lng, w.lat) || now - w.since > 5000);
      if (ready.length) {
        this.waiting = this.waiting.filter((w) => !ready.includes(w));
        for (const w of ready) w.run();
      }
    }
    this.flush(false);
  }

  flush(force: boolean) {
    const now = performance.now();
    const sim = this.sim;
    const fast = sim.isFast();
    if ((this.roadsDirty || this.tileDirty) && (force || now - this.lastRoads > (fast ? 20000 : 1500))) {
      this.lastRoads = now;
      if (this.roadsDirty) {
        this.roadsDirty = false;
        for (const r of sim.regions.active()) if (r.detail) r.roads = this.roadData(this.waysByRegion.get(r.id) ?? []);
        sim.markGraphDirty();
      }
      if (this.tileDirty) {
        this.tileDirty = false;
        this.postTile();
      }
    }
    if (fast) return;
    // Sites rise day by day.
    const day = this.today;
    if (day !== this.lastSiteDay && now - this.lastSites > 1500) {
      this.lastSites = now;
      this.lastSiteDay = day;
      for (const r of sim.regions.active()) {
        const ids = this.byRegion.get(r.id);
        if (!ids) continue;
        for (const id of ids) {
          const l = this.lots.get(id)!;
          if (l.done >= day - 2 && l.start <= day) {
            this.dirtyRender.add(r.id);
            break;
          }
        }
      }
    }
    if (this.dirtyRender.size) {
      for (const rid of this.dirtyRender) {
        const r = sim.regions.get(rid);
        if (r && r.state === 'ACTIVE' && r.detail) this.postRender(r);
      }
      this.dirtyRender.clear();
    }
  }

  /** A cell's town (for prices and wages): its people, or 0. */
  townPop(r: Region): number {
    const t = this.regionTown.get(r.id);
    return t == null ? 0 : this.towns[t].pop;
  }

  /** The town that owns a cell, if any. */
  townOf(rid: number): Town | null {
    const t = this.regionTown.get(rid);
    return t == null ? null : this.towns[t];
  }

  /** Lots and homes standing, for the world view. */
  totals() {
    let built = 0, sites = 0;
    const day = this.today;
    for (const l of this.lots.values()) if (l.done <= day) built++;
    else sites++;
    let km = 0;
    for (const w of this.ways.values()) for (let k = 0; k < w.nodes.length - 1; k++) km += fastDist(this.nx[w.nodes[k]], this.ny[w.nodes[k]], this.nx[w.nodes[k + 1]], this.ny[w.nodes[k + 1]]) / 1000;
    return { towns: this.towns.length, built, sites, km };
  }

  // =====================================================================
  // Saving
  // =====================================================================

  save(): Record<string, unknown> {
    const lots = [...this.lots.values()];
    const L = lots.length;
    const cols = {
      id: new Float64Array(L), town: new Int32Array(L), x: new Float64Array(L), y: new Float64Array(L), w: new Float32Array(L), d: new Float32Array(L),
      ang: new Float32Array(L), t: new Uint8Array(L), fl: new Uint8Array(L), start: new Int32Array(L), done: new Int32Array(L),
      homes: new Int32Array(L), jobs: new Int32Array(L), seats: new Int32Array(L), col: new Uint8Array(L), names: {} as Record<number, string>,
    };
    lots.forEach((l, i) => {
      cols.id[i] = l.id;
      cols.town[i] = l.town;
      cols.x[i] = l.x;
      cols.y[i] = l.y;
      cols.w[i] = l.w;
      cols.d[i] = l.d;
      cols.ang[i] = l.ang;
      cols.t[i] = l.t;
      cols.fl[i] = l.fl;
      cols.start[i] = l.start;
      cols.done[i] = l.done;
      cols.homes[i] = l.homes;
      cols.jobs[i] = l.jobs;
      cols.seats[i] = l.seats;
      cols.col[i] = l.col;
      if (l.name) cols.names[i] = l.name;
    });
    return {
      v: 1, code: this.code, seq: this.seq,
      nx: Float64Array.from(this.nx), ny: Float64Array.from(this.ny),
      towns: this.towns.map((t) => ({ ...t, slots: undefined, stubs: undefined, ends: undefined })),
      ways: [...this.ways.values()].map((w) => [w.id, w.cls, w.town, ...w.nodes]),
      lots: cols,
      slots: this.slots.map((s) => [s.x, s.y, s.nx, s.ny, s.ang, s.town, s.used ? 1 : 0]),
      stubs: this.stubs.map((s) => [s.node, s.ang, s.town, s.used ? 1 : 0]),
      ends: this.ends.map((e) => [e.node, e.ang, e.cls, e.town, e.way, e.used ? 1 : 0]),
      fields: [...this.fields.values()].map((f) => [f.id, f.lot, f.x, f.y, f.w, f.d, f.ang, f.col]),
    };
  }

  load(s: Record<string, any>) {
    this.code = s.code ?? '';
    this.seq = { ...this.seq, ...s.seq };
    this.nx = Array.from(s.nx as Float64Array);
    this.ny = Array.from(s.ny as Float64Array);
    this.towns = (s.towns as Town[]).map((t) => ({ ...t, slots: [], stubs: [], ends: [], homes: 0, jobs: 0, seats: 0, sj: new Array(14).fill(0), n: new Array(N_LT).fill(0) }));
    for (const a of s.ways as number[][]) {
      const w: Way = { id: a[0], cls: a[1], town: a[2], nodes: a.slice(3) };
      this.ways.set(w.id, w);
      this.indexWay(w);
    }
    const c = s.lots;
    for (let i = 0; i < c.id.length; i++) {
      const l: Lot = {
        id: c.id[i], town: c.town[i], x: c.x[i], y: c.y[i], w: c.w[i], d: c.d[i], ang: c.ang[i], t: c.t[i], fl: c.fl[i], start: c.start[i], done: c.done[i],
        homes: c.homes[i], jobs: c.jobs[i], seats: c.seats[i], col: c.col[i], name: c.names[i],
      };
      this.lots.set(l.id, l);
      this.indexLot(l);
      this.count(this.towns[l.town], l, 1);
    }
    (s.slots as number[][]).forEach((a, i) => {
      this.slots.push({ x: a[0], y: a[1], nx: a[2], ny: a[3], ang: a[4], town: a[5], used: !!a[6] });
      this.slotH.add(i, a[0], a[1], a[0], a[1]);
      if (!a[6]) this.towns[a[5]].slots.push(i);
    });
    (s.stubs as number[][]).forEach((a, i) => {
      this.stubs.push({ node: a[0], ang: a[1], town: a[2], used: !!a[3] });
      if (!a[3]) this.towns[a[2]].stubs.push(i);
    });
    (s.ends as number[][]).forEach((a, i) => {
      this.ends.push({ node: a[0], ang: a[1], cls: a[2], town: a[3], way: a[4], used: !!a[5] });
      if (!a[5]) this.towns[a[3]].ends.push(i);
    });
    for (const a of s.fields as number[][]) this.putField({ id: a[0], lot: a[1], x: a[2], y: a[3], w: a[4], d: a[5], ang: a[6], col: a[7] });
    // Each cell's totals and names come from what stands in it.
    const regions = this.sim.regions;
    for (const t of this.towns) this.claim(regions.grid.idOf(t.x, t.y), t, true);
    for (const [rid, ids] of this.byRegion) {
      const r = regions.getOrCreate(rid);
      let h = 0, j = 0, sc = 0, town = -1;
      for (const id of ids) {
        const l = this.lots.get(id)!;
        h += l.homes;
        j += l.jobs;
        sc += l.seats;
        if (town < 0) town = l.town;
      }
      if (town >= 0) this.claim(rid, this.towns[town]);
      r.homeCap = h;
      r.jobCap = j;
      r.schoolCap = sc;
      r.built = 0;
      r.capKnown = true;
      regions.touchCapacity(r);
    }
    this.tileDirty = true;
    this.flush(true);
  }
}

/** The development level of a young town: wages grow as it does (a hamlet ~0.3, a city of a million 1). */
export function devLevel(pop: number) {
  return 0.3 + 0.7 * Math.min(1, Math.log10(1 + pop) / 6);
}
