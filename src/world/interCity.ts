/**
 * The coarse long-distance network: motorway/trunk/primary roads from every loaded super-tile,
 * compressed so graph nodes are only junctions and way ends; each edge keeps a simplified
 * geometry. Long trips route here between towns whose local streets may never be loaded.
 */
import { fastDist } from '../shared/geo';
import type { TilePayload } from '../shared/types';
import { AStar } from '../path/astar';
import type { Path } from '../path/router';
import type { CostGraph } from './roadGraph';
import { GridIndex } from './spatialIndex';

export class InterCityGraph implements CostGraph {
  tiles = new Map<number, TilePayload>();
  nodeCount = 0;
  lng = new Float64Array(0);
  lat = new Float64Array(0);
  osmIds = new Float64Array(0);
  adjStart = new Uint32Array(1);
  adjTo = new Int32Array(0);
  cost = new Float32Array(0);
  private adjEdge = new Int32Array(0);
  private adjRev = new Uint8Array(0);
  private edgeStart = new Uint32Array(1);
  private edgeGeom = new Float64Array(0);
  private edgeLen = new Float32Array(0);
  private vmax = 30;
  private grid: GridIndex | null = null;
  private astar: AStar | null = null;
  version = 0;
  dirty = false;

  addTile(t: TilePayload) {
    this.tiles.set(t.tileId, t);
    this.dirty = true;
  }

  rebuild() {
    this.dirty = false;
    this.version++;
    const coord = new Map<number, [number, number]>();
    const use = new Map<number, number>();
    const ways: { nodes: number[]; speed: number }[] = [];
    const seen = new Set<number>();
    for (const t of this.tiles.values()) {
      const r = t.roads;
      for (let i = 0; i < r.nodeIds.length; i++) if (!coord.has(r.nodeIds[i])) coord.set(r.nodeIds[i], [r.nodeLng[i], r.nodeLat[i]]);
      for (let w = 0; w < r.wayCount; w++) {
        if (seen.has(r.wayIds[w])) continue;
        seen.add(r.wayIds[w]);
        const nodes: number[] = [];
        for (let k = r.wayNodeStart[w]; k < r.wayNodeStart[w + 1]; k++) nodes.push(r.wayNodes[k]);
        ways.push({ nodes, speed: r.waySpeed[w] });
        for (let k = 0; k < nodes.length; k++) {
          const end = k === 0 || k === nodes.length - 1;
          use.set(nodes[k], (use.get(nodes[k]) ?? 0) + (end ? 2 : 1));
        }
      }
    }

    const index = new Map<number, number>();
    const lng: number[] = [], lat: number[] = [], osm: number[] = [];
    const nodeOf = (id: number) => {
      let k = index.get(id);
      if (k === undefined) {
        const c = coord.get(id)!;
        k = lng.length;
        index.set(id, k);
        lng.push(c[0]);
        lat.push(c[1]);
        osm.push(id);
      }
      return k;
    };
    const ea: number[] = [], eb: number[] = [], et: number[] = [], elen: number[] = [];
    const egs: number[] = [0], geom: number[] = [];
    let vmax = 10;
    for (const w of ways) {
      if (w.speed > vmax) vmax = w.speed;
      let a = nodeOf(w.nodes[0]);
      let c = coord.get(w.nodes[0])!;
      let pts: number[] = [c[0], c[1]];
      let len = 0, lastKept = c;
      for (let k = 1; k < w.nodes.length; k++) {
        const id = w.nodes[k];
        const p = coord.get(id)!;
        len += fastDist(c[0], c[1], p[0], p[1]);
        c = p;
        const junction = (use.get(id) ?? 0) >= 2;
        if (junction) {
          pts.push(p[0], p[1]);
          const b = nodeOf(id);
          if (b !== a) {
            ea.push(a);
            eb.push(b);
            elen.push(len);
            et.push(len / w.speed);
            for (const v of pts) geom.push(v);
            egs.push(geom.length / 2);
          }
          a = b;
          pts = [p[0], p[1]];
          len = 0;
          lastKept = p;
        } else if (fastDist(lastKept[0], lastKept[1], p[0], p[1]) > 80) {
          pts.push(p[0], p[1]);
          lastKept = p;
        }
      }
    }

    const N = lng.length, E = ea.length;
    const deg = new Uint32Array(N);
    for (let e = 0; e < E; e++) {
      deg[ea[e]]++;
      deg[eb[e]]++;
    }
    const start = new Uint32Array(N + 1);
    for (let i = 0; i < N; i++) start[i + 1] = start[i] + deg[i];
    const fill = start.slice(0, N);
    const to = new Int32Array(2 * E), cost = new Float32Array(2 * E), adjEdge = new Int32Array(2 * E), adjRev = new Uint8Array(2 * E);
    for (let e = 0; e < E; e++) {
      let k = fill[ea[e]]++;
      to[k] = eb[e];
      cost[k] = et[e];
      adjEdge[k] = e;
      k = fill[eb[e]]++;
      to[k] = ea[e];
      cost[k] = et[e];
      adjEdge[k] = e;
      adjRev[k] = 1;
    }
    this.nodeCount = N;
    this.lng = Float64Array.from(lng);
    this.lat = Float64Array.from(lat);
    this.osmIds = Float64Array.from(osm);
    this.adjStart = start;
    this.adjTo = to;
    this.cost = cost;
    this.adjEdge = adjEdge;
    this.adjRev = adjRev;
    this.edgeStart = Uint32Array.from(egs);
    this.edgeGeom = Float64Array.from(geom);
    this.edgeLen = Float32Array.from(elen);
    this.vmax = vmax;
    this.astar = N ? new AStar(this) : null;
    if (N) {
      let s = 0;
      for (let i = 0; i < N; i++) s += lat[i];
      const grid = new GridIndex(0.02, s / N);
      for (let i = 0; i < N; i++) if (deg[i]) grid.insert(i, lng[i], lat[i]);
      this.grid = grid;
    } else this.grid = null;
  }

  get edgeCount() {
    return this.edgeLen.length;
  }

  nearestNode(lng: number, lat: number, maxM = 20000, ok?: (i: number) => boolean): number {
    if (!this.grid) return -1;
    return this.grid.nearest(lng, lat, maxM, (i) => [this.lng[i], this.lat[i]], ok);
  }

  /** Route between two coarse nodes, following each edge's geometry. */
  route(src: number, dst: number): Path | null {
    if (!this.astar || src < 0 || dst < 0) return null;
    if (src === dst) {
      return { pts: Float64Array.of(this.lng[src], this.lat[src]), cum: Float64Array.of(0), total: 0, dist: 0 };
    }
    const res = this.astar.search(src, dst, this.cost, this.vmax, 2000000);
    if (!res) return null;
    const pts: number[] = [this.lng[src], this.lat[src]];
    const cum: number[] = [0];
    let dist = 0;
    for (let i = 1; i < res.nodes.length; i++) {
      const v = res.nodes[i];
      const entry = this.astar.entryInto(v);
      const e = this.adjEdge[entry];
      const rev = this.adjRev[entry] === 1;
      const s = this.edgeStart[e], t = this.edgeStart[e + 1];
      const t0 = res.cum[i - 1], dt = res.cum[i] - t0;
      const L = this.edgeLen[e] || 1;
      let acc = 0;
      const count = t - s;
      for (let k = 1; k < count; k++) {
        const a = rev ? t - k : s + k - 1;
        const b = rev ? t - k - 1 : s + k;
        const ax = this.edgeGeom[a * 2], ay = this.edgeGeom[a * 2 + 1];
        const bx = this.edgeGeom[b * 2], by = this.edgeGeom[b * 2 + 1];
        acc += fastDist(ax, ay, bx, by);
        pts.push(bx, by);
        cum.push(t0 + (dt * Math.min(acc, L)) / L);
      }
      cum[cum.length - 1] = res.cum[i];
      dist += L;
    }
    return { pts: Float64Array.from(pts), cum: Float64Array.from(cum), total: res.cum[res.cum.length - 1], dist };
  }

  /** Paths for drawing the network: [start offsets, coords]. */
  renderPaths(): { start: Uint32Array; coords: Float64Array } {
    return { start: this.edgeStart.slice(), coords: this.edgeGeom.slice() };
  }
}
