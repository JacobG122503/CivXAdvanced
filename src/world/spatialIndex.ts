/**
 * Uniform lat/lng bucket grid: nearest-point queries with expanding rings.
 * Used for road nodes (snapping) and for buildings of each role (job/school/home search).
 */
import { fastDist } from '../shared/geo';

export class GridIndex {
  private cells = new Map<number, number[]>();
  private kx: number;
  /** Cell extent of everything ever inserted, so searches stop at the edge of the data. */
  private x0 = Infinity;
  private x1 = -Infinity;
  private y0 = Infinity;
  private y1 = -Infinity;
  /** Entries held. With few of them, a plain scan beats walking rings of empty cells. */
  private count = 0;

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
    const ix = this.ixOf(lng), iy = this.iyOf(lat);
    if (ix < this.x0) this.x0 = ix;
    if (ix > this.x1) this.x1 = ix;
    if (iy < this.y0) this.y0 = iy;
    if (iy > this.y1) this.y1 = iy;
    const k = this.key(ix, iy);
    let arr = this.cells.get(k);
    if (!arr) this.cells.set(k, (arr = []));
    arr.push(id);
    this.count++;
  }

  remove(id: number, lng: number, lat: number) {
    const k = this.key(this.ixOf(lng), this.iyOf(lat));
    const arr = this.cells.get(k);
    if (!arr) return;
    const i = arr.indexOf(id);
    if (i >= 0) {
      arr[i] = arr[arr.length - 1];
      arr.pop();
      this.count--;
    }
    if (!arr.length) this.cells.delete(k);
  }

  /** Visit the occupied cells on ring r around (cx, cy): only its perimeter, clipped to the data. */
  private ring(cx: number, cy: number, r: number, visit: (arr: number[]) => void) {
    const xa = cx - r, xb = cx + r, ya = cy - r, yb = cy + r;
    if (xa > this.x1 || xb < this.x0 || ya > this.y1 || yb < this.y0) return;
    const cell = (ix: number, iy: number) => {
      const arr = this.cells.get(this.key(ix, iy));
      if (arr) visit(arr);
    };
    if (r === 0) return cell(cx, cy);
    const lo = Math.max(xa, this.x0), hi = Math.min(xb, this.x1);
    if (ya >= this.y0 && ya <= this.y1) for (let ix = lo; ix <= hi; ix++) cell(ix, ya);
    if (yb >= this.y0 && yb <= this.y1) for (let ix = lo; ix <= hi; ix++) cell(ix, yb);
    const vlo = Math.max(ya + 1, this.y0), vhi = Math.min(yb - 1, this.y1);
    if (xa >= this.x0 && xa <= this.x1) for (let iy = vlo; iy <= vhi; iy++) cell(xa, iy);
    if (xb >= this.x0 && xb <= this.x1) for (let iy = vlo; iy <= vhi; iy++) cell(xb, iy);
  }

  /** Has ring r grown to cover all the data? */
  private covers(cx: number, cy: number, r: number) {
    return cx - r <= this.x0 && cx + r >= this.x1 && cy - r <= this.y0 && cy + r >= this.y1;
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
    if (!this.cells.size) return best;
    if (this.count <= 64) {
      for (const arr of this.cells.values())
        for (const id of arr) {
          const p = pos(id);
          const d = fastDist(lng, lat, p[0], p[1]);
          if (d < bestD && (!ok || ok(id))) {
            bestD = d;
            best = id;
          }
        }
      return best;
    }
    for (let r = 0; r <= maxRing; r++) {
      if (r > 0 && (r - 1) * cellM > bestD) break;
      this.ring(cx, cy, r, (arr) => {
        for (const id of arr) {
          const p = pos(id);
          const d = fastDist(lng, lat, p[0], p[1]);
          if (d < bestD && (!ok || ok(id))) {
            bestD = d;
            best = id;
          }
        }
      });
      if (this.covers(cx, cy, r)) break;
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
    if (!this.cells.size) return [];
    if (this.count <= 64) {
      for (const arr of this.cells.values())
        for (const id of arr) {
          const p = pos(id);
          const d = fastDist(lng, lat, p[0], p[1]);
          if (d <= maxM && (!ok || ok(id))) found.push({ id, d });
        }
      found.sort((a, b) => a.d - b.d);
      return found.slice(0, k).map((f) => f.id);
    }
    for (let r = 0; r <= maxRing; r++) {
      if (found.length >= k && (r - 1) * cellM > found[found.length - 1].d) break;
      this.ring(cx, cy, r, (arr) => {
        for (const id of arr) {
          const p = pos(id);
          const d = fastDist(lng, lat, p[0], p[1]);
          if (d > maxM || (ok && !ok(id))) continue;
          found.push({ id, d });
        }
      });
      found.sort((a, b) => a.d - b.d);
      if (found.length > k * 3) found.length = k * 3;
      if (this.covers(cx, cy, r)) break;
    }
    return found.slice(0, k).map((f) => f.id);
  }
}
