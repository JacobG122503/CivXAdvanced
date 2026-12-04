/**
 * Uniform lat/lng bucket grid: nearest-point queries with expanding rings.
 * Used for road nodes (snapping) and for buildings of each role (job/school/home search).
 */
import { fastDist } from '../shared/geo';

export class GridIndex {
  private cells = new Map<number, number[]>();
  private kx: number;

  /** cellDeg: bucket size in degrees; lat0: latitude used to scale longitudes. */
  constructor(private cellDeg: number, lat0: number) {
    this.kx = Math.cos((lat0 * Math.PI) / 180);
  }

  private key(ix: number, iy: number) {
    return (ix + 400000) * 400000 + (iy + 200000);
  }
  private ixOf(lng: number) {
    return Math.floor((lng * this.kx) / this.cellDeg);
  }
  private iyOf(lat: number) {
    return Math.floor(lat / this.cellDeg);
  }

  insert(id: number, lng: number, lat: number) {
    const k = this.key(this.ixOf(lng), this.iyOf(lat));
    let arr = this.cells.get(k);
    if (!arr) this.cells.set(k, (arr = []));
    arr.push(id);
  }

  remove(id: number, lng: number, lat: number) {
    const k = this.key(this.ixOf(lng), this.iyOf(lat));
    const arr = this.cells.get(k);
    if (!arr) return;
    const i = arr.indexOf(id);
    if (i >= 0) {
      arr[i] = arr[arr.length - 1];
      arr.pop();
    }
    if (!arr.length) this.cells.delete(k);
  }

  get size() {
    let n = 0;
    for (const a of this.cells.values()) n += a.length;
    return n;
  }

  /**
   * Nearest id within maxM metres that passes `ok`. pos(id) gives coordinates.
   * Rings expand until the ring's inner distance exceeds the best match.
   */
  nearest(
    lng: number, lat: number, maxM: number,
    pos: (id: number) => [number, number],
    ok?: (id: number) => boolean,
  ): number {
    const cx = this.ixOf(lng), cy = this.iyOf(lat);
    const cellM = this.cellDeg * 110540;
    const maxRing = Math.ceil(maxM / cellM) + 1;
    let best = -1, bestD = maxM;
    for (let r = 0; r <= maxRing; r++) {
      if (r > 0 && (r - 1) * cellM > bestD) break;
      for (let ix = cx - r; ix <= cx + r; ix++)
        for (let iy = cy - r; iy <= cy + r; iy++) {
          if (r > 0 && ix !== cx - r && ix !== cx + r && iy !== cy - r && iy !== cy + r) continue;
          const arr = this.cells.get(this.key(ix, iy));
          if (!arr) continue;
          for (const id of arr) {
            const p = pos(id);
            const d = fastDist(lng, lat, p[0], p[1]);
            if (d < bestD && (!ok || ok(id))) {
              bestD = d;
              best = id;
            }
          }
        }
    }
    return best;
  }

  /** Up to k nearest ids within maxM that pass `ok`, closest first. */
  kNearest(
    lng: number, lat: number, maxM: number, k: number,
    pos: (id: number) => [number, number],
    ok?: (id: number) => boolean,
  ): number[] {
    const cx = this.ixOf(lng), cy = this.iyOf(lat);
    const cellM = this.cellDeg * 110540;
    const maxRing = Math.ceil(maxM / cellM) + 1;
    const found: { id: number; d: number }[] = [];
    for (let r = 0; r <= maxRing; r++) {
      if (found.length >= k && (r - 1) * cellM > found[found.length - 1].d) break;
      for (let ix = cx - r; ix <= cx + r; ix++)
        for (let iy = cy - r; iy <= cy + r; iy++) {
          if (r > 0 && ix !== cx - r && ix !== cx + r && iy !== cy - r && iy !== cy + r) continue;
          const arr = this.cells.get(this.key(ix, iy));
          if (!arr) continue;
          for (const id of arr) {
            const p = pos(id);
            const d = fastDist(lng, lat, p[0], p[1]);
            if (d > maxM || (ok && !ok(id))) continue;
            found.push({ id, d });
          }
        }
      found.sort((a, b) => a.d - b.d);
      if (found.length > k * 3) found.length = k * 3;
    }
    return found.slice(0, k).map((f) => f.id);
  }
}
