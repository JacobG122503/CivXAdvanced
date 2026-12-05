/** Small geodesy helpers and the region / super-tile grid arithmetic. */
import type { BBox } from './types';

const R = 6371008.8;
const D2R = Math.PI / 180;

export function haversine(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * D2R;
  const dLng = (lng2 - lng1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Fast flat-earth distance in metres; good to <0.5% over a few tens of km. */
export function fastDist(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const k = Math.cos(((lat1 + lat2) / 2) * D2R);
  const dx = (lng2 - lng1) * k * 111320;
  const dy = (lat2 - lat1) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Area of a lng/lat ring in m² (shoelace on a local projection). */
export function ringArea(coords: ArrayLike<number>, start: number, end: number): number {
  if (end - start < 6) return 0;
  const lat0 = coords[start + 1];
  const kx = Math.cos(lat0 * D2R) * 111320;
  const ky = 110540;
  let a = 0;
  for (let i = start; i < end - 2; i += 2) {
    const x1 = coords[i] * kx, y1 = coords[i + 1] * ky;
    const x2 = coords[i + 2] * kx, y2 = coords[i + 3] * ky;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function pointInRing(x: number, y: number, ring: ArrayLike<number>, start = 0, end = ring.length): boolean {
  let inside = false;
  for (let i = start, j = end - 2; i < end; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- grids ----------

/** A regular lat/lng grid whose cells are identified by one integer. */
export class Grid {
  readonly nx: number;
  constructor(readonly size: number) {
    this.nx = Math.round(360 / size);
  }
  ix(lng: number) {
    return Math.floor((lng + 180) / this.size + 1e-9);
  }
  iy(lat: number) {
    return Math.floor((lat + 90) / this.size + 1e-9);
  }
  idOf(lng: number, lat: number): number {
    return this.iy(lat) * this.nx + this.ix(lng);
  }
  idAt(ix: number, iy: number): number {
    return iy * this.nx + (((ix % this.nx) + this.nx) % this.nx);
  }
  cellOf(id: number): [number, number] {
    return [id % this.nx, Math.floor(id / this.nx)];
  }
  bbox(id: number): BBox {
    const [ix, iy] = this.cellOf(id);
    const w = round6(ix * this.size - 180);
    const s = round6(iy * this.size - 90);
    return [w, s, round6(w + this.size), round6(s + this.size)];
  }
  center(id: number): [number, number] {
    const b = this.bbox(id);
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  }
  /** Ids of every cell overlapping the bbox. */
  cellsIn(b: BBox, limit = 4000): number[] {
    const out: number[] = [];
    const x0 = this.ix(b[0]), x1 = this.ix(b[2]);
    const y0 = this.iy(b[1]), y1 = this.iy(b[3]);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        out.push(this.idAt(x, y));
        if (out.length >= limit) return out;
      }
    return out;
  }
}

export function round6(v: number) {
  return Math.round(v * 1e6) / 1e6;
}

export function bboxContains(b: BBox, lng: number, lat: number) {
  return lng >= b[0] && lng < b[2] && lat >= b[1] && lat < b[3];
}

const RAD = Math.PI / 180;

/** Initial compass bearing (degrees clockwise from north) from one point to another. */
export function bearing(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const p1 = lat1 * RAD, p2 = lat2 * RAD, dl = (lng2 - lng1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** The point a fraction f (0-1) of the way along the great circle from one point to another. */
export function alongGreatCircle(lng1: number, lat1: number, lng2: number, lat2: number, f: number, out: [number, number] = [0, 0]): [number, number] {
  const p1 = lat1 * RAD, l1 = lng1 * RAD, p2 = lat2 * RAD, l2 = lng2 * RAD;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2;
  const d = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  if (d < 1e-9) {
    out[0] = lng1;
    out[1] = lat1;
    return out;
  }
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  out[0] = Math.atan2(y, x) / RAD;
  out[1] = Math.atan2(z, Math.sqrt(x * x + y * y)) / RAD;
  return out;
}
