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

  /** Country (index into codes) at a point: that of the nearest city within reach, else -1. */
  countryAt(lng: number, lat: number): number {
    for (const km of [40, 150, 600]) {
      const i = this.nearest(lng, lat, km);
      if (i >= 0) return this.country[i];
    }
    return -1;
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
