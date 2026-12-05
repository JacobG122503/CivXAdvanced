/**
 * Uniform lat/lng bucket grid: nearest-point queries with expanding rings.
 * Used for road nodes (snapping) and for buildings of each role (job/school/home search).
 * Each cell keeps its points' coordinates beside their ids, so a search reads no other data.
 */

const D2R = Math.PI / 180;

interface Cell {
  ids: number[];
  xs: number[];
  ys: number[];
}

export class GridIndex {
  private cells = new Map<number, Cell>();
  private kx: number;
  /** Cell extent of everything ever inserted, so searches stop at the edge of the data. */
  private x0 = Infinity;
  private x1 = -Infinity;
  private y0 = Infinity;
  private y1 = -Infinity;
  /** Entries held. With few of them, a plain scan beats walking rings of empty cells. */
  private count = 0;
  /** Scratch for the k best of a search. */
  private bestD = new Float64Array(16);
  private bestId: number[] = [];

  /** cellDeg: bucket size in degrees; lat0: latitude used to scale longitudes. */
  constructor(private cellDeg: number, lat0: number) {
    this.kx = Math.cos(lat0 * D2R);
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
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = { ids: [], xs: [], ys: [] }));
    c.ids.push(id);
    c.xs.push(lng);
    c.ys.push(lat);
    this.count++;
  }

  remove(id: number, lng: number, lat: number) {
    const k = this.key(this.ixOf(lng), this.iyOf(lat));
    const c = this.cells.get(k);
    if (!c) return;
    const i = c.ids.indexOf(id);
    if (i >= 0) {
      const last = c.ids.length - 1;
      c.ids[i] = c.ids[last];
      c.xs[i] = c.xs[last];
      c.ys[i] = c.ys[last];
      c.ids.pop();
      c.xs.pop();
      c.ys.pop();
      this.count--;
    }
    if (!c.ids.length) this.cells.delete(k);
  }

  /** Visit the occupied cells on ring r around (cx, cy): only its perimeter, clipped to the data. */
  private ring(cx: number, cy: number, r: number, visit: (c: Cell) => void) {
    const xa = cx - r, xb = cx + r, ya = cy - r, yb = cy + r;
    if (xa > this.x1 || xb < this.x0 || ya > this.y1 || yb < this.y0) return;
    const cell = (ix: number, iy: number) => {
      const c = this.cells.get(this.key(ix, iy));
      if (c) visit(c);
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
    return this.count;
  }

  /** Nearest id within maxM metres that passes `ok`, or -1. */
  nearest(lng: number, lat: number, maxM: number, ok?: (id: number) => boolean): number {
    const [id] = this.kNearest(lng, lat, maxM, 1, ok);
    return id ?? -1;
  }

  /**
   * Up to k nearest ids within maxM that pass `ok`, closest first. Rings expand until the ring's
   * inner distance exceeds the k-th best match.
   */
  kNearest(lng: number, lat: number, maxM: number, k: number, ok?: (id: number) => boolean): number[] {
    if (!this.count || k <= 0) return [];
    if (this.bestD.length < k) this.bestD = new Float64Array(k * 2);
    const bd = this.bestD, bi = this.bestId;
    let n = 0;
    // Squared metres on a local flat projection.
    const mx = Math.cos(lat * D2R) * 111320, my = 110540;
    const max2 = maxM * maxM;
    const consider = (c: Cell) => {
      const ids = c.ids, xs = c.xs, ys = c.ys;
      for (let j = 0; j < ids.length; j++) {
        const dx = (xs[j] - lng) * mx, dy = (ys[j] - lat) * my;
        const d = dx * dx + dy * dy;
        if (d > max2 || (n === k && d >= bd[k - 1])) continue;
        const id = ids[j];
        if (ok && !ok(id)) continue;
        // Insert into the sorted k best.
        let i = n < k ? n++ : k - 1;
        while (i > 0 && bd[i - 1] > d) {
          bd[i] = bd[i - 1];
          bi[i] = bi[i - 1];
          i--;
        }
        bd[i] = d;
        bi[i] = id;
      }
    };
    if (this.count <= 64) {
      for (const c of this.cells.values()) consider(c);
    } else {
      const cx = this.ixOf(lng), cy = this.iyOf(lat);
      const cellM = this.cellDeg * 110540;
      const maxRing = Math.ceil(maxM / cellM) + 1;
      for (let r = 0; r <= maxRing; r++) {
        if (n === k && r > 0) {
          const inner = (r - 1) * cellM;
          if (inner * inner > bd[k - 1]) break;
        }
        this.ring(cx, cy, r, consider);
        if (this.covers(cx, cy, r)) break;
      }
    }
    return bi.slice(0, n);
  }
}
