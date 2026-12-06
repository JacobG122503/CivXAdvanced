/**
 * The world's cities (every place of 1,000+ people, from GeoNames; see scripts/build-cities.mjs):
 * where migrants can go anywhere on Earth, what a stretch of countryside is called, and which
 * country a point is in.
 */
import { haversine } from '../shared/geo';
import type { Rng } from '../sim/rng';

/** Coarse cells (1°) weigh far destinations; fine cells (0.25°) answer "what's within x km". */
const CELL = 1;
const NX = 360 / CELL;
const cellKey = (lng: number, lat: number) => Math.floor((lat + 90) / CELL) * NX + (((Math.floor((lng + 180) / CELL) % NX) + NX) % NX);
const FINE = 0.25;
const FNX = 360 / FINE;
const fineKey = (ix: number, iy: number) => iy * FNX + (((ix % FNX) + FNX) % FNX);

let regionNames: Intl.DisplayNames | null = null;
try {
  regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionNames = null;
}

/** Even-odd point in ring (flat [x0, y0, x1, y1, ...]). */
function inRing(x: number, y: number, r: Float64Array) {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Population weight used when choosing among cities: big cities pull more, but not linearly. */
const pull = (pop: number) => Math.pow(pop, 0.9);

interface Cell {
  ids: Int32Array;
  /** Cumulative pull of the cell's cities. */
  cum: Float64Array;
}

export class Gazetteer {
  readonly n: number;
  readonly lng: Float32Array;
  readonly lat: Float32Array;
  readonly pop: Uint32Array;
  readonly country: Uint16Array;
  readonly codes: string[];
  readonly names: string[];
  /** Each city's state, province or other first-level division (index into stateNames, 0xffff = none). */
  readonly state: Uint16Array;
  readonly stateNames: string[];
  private cells = new Map<number, Cell>();
  private fine = new Map<number, number[]>();
  /** Cumulative pull over all cities, and per country. */
  private worldCum: Float64Array;
  private byCountry: { ids: Int32Array; cum: Float64Array }[] = [];

  constructor(buf: ArrayBuffer) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'CITY') throw new Error('bad cities file');
    const n = dv.getUint32(4, true);
    const nc = dv.getUint32(8, true);
    const nameBytes = dv.getUint32(12, true);
    let o = 16;
    this.codes = [];
    for (let i = 0; i < nc; i++) this.codes.push(String.fromCharCode(dv.getUint8(o + i * 2), dv.getUint8(o + i * 2 + 1)));
    o += (nc * 2 + 3) & ~3;
    this.n = n;
    this.lng = new Float32Array(buf.slice(o, o + n * 4));
    o += n * 4;
    this.lat = new Float32Array(buf.slice(o, o + n * 4));
    o += n * 4;
    this.pop = new Uint32Array(buf.slice(o, o + n * 4));
    o += n * 4;
    this.country = new Uint16Array(buf.slice(o, o + n * 2));
    o += (n * 2 + 3) & ~3;
    this.names = new TextDecoder().decode(new Uint8Array(buf, o, nameBytes)).split('\n');
    o += (nameBytes + 3) & ~3;
    if (buf.byteLength >= o + n * 2 + 4) {
      this.state = new Uint16Array(buf.slice(o, o + n * 2));
      o += (n * 2 + 3) & ~3;
      const sb = dv.getUint32(o, true);
      this.stateNames = new TextDecoder().decode(new Uint8Array(buf, o + 4, sb)).split('\n');
    } else {
      this.state = new Uint16Array(n).fill(0xffff);
      this.stateNames = [];
    }

    const lists = new Map<number, number[]>();
    const perCountry: number[][] = this.codes.map(() => []);
    this.worldCum = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const k = cellKey(this.lng[i], this.lat[i]);
      let l = lists.get(k);
      if (!l) lists.set(k, (l = []));
      l.push(i);
      perCountry[this.country[i]].push(i);
      const fk = fineKey(Math.floor((this.lng[i] + 180) / FINE), Math.floor((this.lat[i] + 90) / FINE));
      let fl = this.fine.get(fk);
      if (!fl) this.fine.set(fk, (fl = []));
      fl.push(i);
      acc += pull(this.pop[i]);
      this.worldCum[i] = acc;
    }
    for (const [k, l] of lists) {
      const cum = new Float64Array(l.length);
      let a = 0;
      l.forEach((i, j) => (cum[j] = a += pull(this.pop[i])));
      this.cells.set(k, { ids: Int32Array.from(l), cum });
    }
    this.byCountry = perCountry.map((l) => {
      const cum = new Float64Array(l.length);
      let a = 0;
      l.forEach((i, j) => (cum[j] = a += pull(this.pop[i])));
      return { ids: Int32Array.from(l), cum };
    });
  }

  /** Cities within `km` of a point (flat-earth distance: fine within a few hundred km). */
  within(lng: number, lat: number, km: number, fn: (i: number, km: number) => void) {
    const kx = 111.32 * Math.max(0.02, Math.cos((lat * Math.PI) / 180)), km2 = km * km;
    const dLat = km / 110.57, dLng = Math.min(180, km / kx);
    const x0 = Math.floor((lng - dLng + 180) / FINE), x1 = Math.floor((lng + dLng + 180) / FINE);
    const y0 = Math.max(0, Math.floor((lat - dLat + 90) / FINE)), y1 = Math.min(180 / FINE - 1, Math.floor((lat + dLat + 90) / FINE));
    const seen = x1 - x0 >= FNX ? new Set<number>() : null;
    for (let iy = y0; iy <= y1; iy++)
      for (let ix = x0; ix <= x1; ix++) {
        const k = fineKey(ix, iy);
        if (seen) {
          if (seen.has(k)) continue;
          seen.add(k);
        }
        const l = this.fine.get(k);
        if (!l) continue;
        for (const i of l) {
          let ddx = this.lng[i] - lng;
          if (ddx > 180) ddx -= 360;
          else if (ddx < -180) ddx += 360;
          const dx = ddx * kx, dy = (this.lat[i] - lat) * 110.57;
          const d2 = dx * dx + dy * dy;
          if (d2 <= km2) fn(i, Math.sqrt(d2));
        }
      }
  }

  nearest(lng: number, lat: number, maxKm: number): number {
    let best = -1, bestD = maxKm;
    this.within(lng, lat, maxKm, (i, d) => {
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** The nearest city within reach of a point (-1 in the middle of nowhere). */
  cityAt(lng: number, lat: number): number {
    for (const km of [40, 150, 600]) {
      const i = this.nearest(lng, lat, km);
      if (i >= 0) return i;
    }
    return -1;
  }

  /** Country (index into codes) at a point: that of the nearest city within reach, else -1. */
  countryAt(lng: number, lat: number): number {
    const i = this.cityAt(lng, lat);
    return i >= 0 ? this.country[i] : -1;
  }

  /**
   * State, province or other first-level division at a point ('' if unknown): inside the US by the
   * state lines themselves (towns on a river between two states are common), elsewhere that of the
   * nearest city.
   */
  stateAt(lng: number, lat: number): string {
    for (const s of this.usStates) {
      if (lng < s.minX || lng > s.maxX || lat < s.minY || lat > s.maxY) continue;
      let inside = false;
      for (const ring of s.rings) if (inRing(lng, lat, ring)) inside = !inside;
      if (inside) return s.name;
    }
    const i = this.cityAt(lng, lat);
    const s = i >= 0 ? this.state[i] : 0xffff;
    return s === 0xffff ? '' : this.stateNames[s] ?? '';
  }

  /** US state outlines (us-atlas, from the Census Bureau's boundaries), as lon/lat rings. */
  private usStates: { name: string; rings: Float64Array[]; minX: number; minY: number; maxX: number; maxY: number }[] = [];

  setUsStates(states: { name: string; polygons: number[][][][] }[]) {
    this.usStates = states.map((s) => {
      const rings: Float64Array[] = [];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const poly of s.polygons)
        for (const ring of poly) {
          const a = new Float64Array(ring.length * 2);
          ring.forEach(([x, y], k) => {
            a[k * 2] = x;
            a[k * 2 + 1] = y;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          });
          rings.push(a);
        }
      return { name: s.name, rings, minX, minY, maxX, maxY };
    });
  }

  countryName(ci: number): string {
    if (ci < 0) return '';
    const code = this.codes[ci];
    try {
      return regionNames?.of(code) ?? code;
    } catch {
      return code;
    }
  }

  /**
   * A city between `minKm` and `maxKm` away, chosen by population and by `decay(km)`:
   * cells are weighed first (cheap), then a city within the chosen cell.
   */
  sampleNear(rng: Rng, lng: number, lat: number, minKm: number, maxKm: number, decay: (km: number) => number, accept?: (i: number) => boolean): number {
    const dLat = maxKm / 110.5 + CELL;
    const dLng = Math.min(180, maxKm / (111.3 * Math.max(0.05, Math.cos((lat * Math.PI) / 180))) + CELL);
    const cands: { c: Cell; w: number }[] = [];
    let total = 0;
    const seen = new Set<number>();
    for (let y = Math.floor(lat - dLat); y <= lat + dLat; y += CELL)
      for (let x = Math.floor(lng - dLng); x <= lng + dLng; x += CELL) {
        if (y < -90 || y >= 90) continue;
        const k = cellKey(x + 0.5, y + 0.5);
        if (seen.has(k)) continue;
        seen.add(k);
        const c = this.cells.get(k);
        if (!c) continue;
        const km = haversine(lng, lat, x + 0.5, y + 0.5) / 1000;
        if (km > maxKm + 80 || km < minKm - 80) continue;
        const w = c.cum[c.cum.length - 1] * decay(Math.max(km, minKm));
        if (w <= 0) continue;
        cands.push({ c, w });
        total += w;
      }
    for (let tries = 0; tries < 12 && total > 0; tries++) {
      let u = rng.next() * total;
      let c = cands[cands.length - 1].c;
      for (const x of cands) if ((u -= x.w) <= 0) {
        c = x.c;
        break;
      }
      const i = c.ids[pickCum(c.cum, rng.next() * c.cum[c.cum.length - 1])];
      const km = haversine(lng, lat, this.lng[i], this.lat[i]) / 1000;
      if (km < minKm || km > maxKm) continue;
      if (accept && !accept(i)) continue;
      return i;
    }
    return -1;
  }

  /** A city anywhere in a country (or the whole world), by population. */
  sample(rng: Rng, country = -1): number {
    if (country >= 0) {
      const c = this.byCountry[country];
      if (!c || !c.ids.length) return -1;
      return c.ids[pickCum(c.cum, rng.next() * c.cum[c.cum.length - 1])];
    }
    return pickCum(this.worldCum, rng.next() * this.worldCum[this.n - 1]);
  }
}

function pickCum(cum: Float64Array, u: number): number {
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
