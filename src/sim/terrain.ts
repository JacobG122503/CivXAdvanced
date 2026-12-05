/**
 * The lie of the land for a world built from scratch: elevation from the open Terrain Tiles
 * (terrarium PNGs on AWS: SRTM, ETOPO1 bathymetry and more), read in the sim worker. Sea is ground
 * well below sea level (polders a few metres down stay land); lakes are the dead-flat patches the
 * elevation models fill water with; steep slopes are left alone. Ground not read yet (or with no
 * network, or in the headless check) counts as buildable.
 */
const Z = 12;
const URL = (x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`;
const N = 1 << Z;

export const TERRAIN_SOURCE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

type Tile = Float32Array | null;

export class Terrain {
  private tiles = new Map<number, Tile>();
  private pending = new Set<number>();
  readonly can = typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined' && typeof fetch !== 'undefined';

  private key(tx: number, ty: number) {
    return ty * N + tx;
  }

  private pixel(lng: number, lat: number): { tx: number; ty: number; px: number; py: number } {
    const x = ((lng + 180) / 360) * N;
    const s = Math.sin((lat * Math.PI) / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N;
    const tx = Math.floor(x), ty = Math.floor(y);
    return { tx, ty, px: Math.min(255, Math.floor((x - tx) * 256)), py: Math.min(255, Math.floor((y - ty) * 256)) };
  }

  /** Read the tiles around a point (within km) in the background. */
  want(lng: number, lat: number, km = 3) {
    if (!this.can) return;
    const dLat = km / 110.54, dLng = km / (111.32 * Math.cos((lat * Math.PI) / 180));
    const a = this.pixel(lng - dLng, lat + dLat), b = this.pixel(lng + dLng, lat - dLat);
    for (let ty = a.ty; ty <= b.ty; ty++) for (let tx = a.tx; tx <= b.tx; tx++) this.load(tx, ty);
  }

  private load(tx: number, ty: number) {
    const k = this.key(tx, ty);
    if (this.tiles.has(k) || this.pending.has(k)) return;
    this.pending.add(k);
    fetch(URL(tx, ty))
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => createImageBitmap(b))
      .then((img) => {
        const c = new OffscreenCanvas(256, 256);
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, 256, 256).data;
        const e = new Float32Array(256 * 256);
        for (let i = 0; i < e.length; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
        this.tiles.set(k, e);
      })
      .catch(() => this.tiles.set(k, null))
      .finally(() => this.pending.delete(k));
  }

  /** Elevation in metres, or NaN where it isn't known. */
  elevation(lng: number, lat: number): number {
    const p = this.pixel(lng, lat);
    const t = this.tiles.get(this.key(p.tx, p.ty));
    if (!t) return NaN;
    return t[p.py * 256 + p.px];
  }

  /** Is this spot open ground one could build on: not sea, lake or a steep slope? */
  buildable(lng: number, lat: number): boolean {
    const p = this.pixel(lng, lat);
    const t = this.tiles.get(this.key(p.tx, p.ty));
    if (!t) return true;
    const at = (x: number, y: number) => t[Math.max(0, Math.min(255, y)) * 256 + Math.max(0, Math.min(255, x))];
    const e = at(p.px, p.py);
    if (e < -6) return false;
    // Lakes: elevation models fill water with one exact level.
    let flat = 0, maxD = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const v = at(p.px + dx, p.py + dy);
        if (v === e) flat++;
        maxD = Math.max(maxD, Math.abs(v - e));
      }
    if (flat === 9 && e > -6) return false;
    // About 38 m a pixel at this zoom (less towards the poles): over ~30% is too steep to build on.
    const m = (40075016 * Math.cos((lat * Math.PI) / 180)) / (N * 256);
    return maxD / m < 0.3;
  }

  /** Is it water (sea or lake)? Unknown ground is not. */
  water(lng: number, lat: number): boolean {
    const e = this.elevation(lng, lat);
    if (Number.isNaN(e)) return false;
    if (e < -6) return true;
    return !this.buildable(lng, lat) && this.flatAt(lng, lat);
  }

  private flatAt(lng: number, lat: number) {
    const p = this.pixel(lng, lat);
    const t = this.tiles.get(this.key(p.tx, p.ty));
    if (!t) return false;
    const e = t[p.py * 256 + p.px];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if (t[Math.max(0, Math.min(255, p.py + dy)) * 256 + Math.max(0, Math.min(255, p.px + dx))] !== e) return false;
    return true;
  }

  /** Has the ground here been read? */
  known(lng: number, lat: number) {
    const p = this.pixel(lng, lat);
    return this.tiles.has(this.key(p.tx, p.ty));
  }

  clear() {
    this.tiles.clear();
  }
}
