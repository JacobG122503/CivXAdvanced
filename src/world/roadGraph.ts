/**
 * The routable street graph over every ACTIVE region, stitched into one graph.
 *
 * Nodes are OSM nodes referenced by kept ways; edges join consecutive nodes of a way.
 * Regions stitch together for free: a way crossing a border is returned by both regions'
 * queries with the same way id and node ids, so we dedupe ways by id and merge nodes by id.
 * Stored as CSR (compressed sparse rows) typed arrays with one cost array per travel mode.
 */
import { fastDist } from '../shared/geo';
import { WAY, type RoadData } from '../shared/types';
import { GridIndex } from './spatialIndex';

export const MODE = { WALK: 0, DRIVE: 1 } as const;
export type Mode = (typeof MODE)[keyof typeof MODE];

/** The minimum A* needs. */
export interface CostGraph {
  nodeCount: number;
  lng: Float64Array;
  lat: Float64Array;
  adjStart: Uint32Array;
  adjTo: Int32Array;
}

/** Nodes a connected street network needs to count as a town's (rather than a stray fragment). */
const MAIN_COMPONENT = 30;

export class RoadGraph implements CostGraph {
  nodeCount = 0;
  lng = new Float64Array(0);
  lat = new Float64Array(0);
  osmIds = new Float64Array(0);
  index = new Map<number, number>();
  adjStart = new Uint32Array(1);
  adjTo = new Int32Array(0);
  adjLen = new Float32Array(0);
  /** Seconds to traverse each directed entry; Infinity = not allowed. */
  costWalk = new Float32Array(0);
  costDrive = new Float32Array(0);
  comp = new Int32Array(0);
  /** Nodes in each component. */
  compSize = new Int32Array(0);
  largest = -1;
  componentCount = 0;
  maxDriveSpeed = 1.4;
  segmentCount = 0;
  private grid: GridIndex | null = null;

  static build(roads: RoadData[], walkSpeed: number): RoadGraph {
    const g = new RoadGraph();
    const lngA: number[] = [], latA: number[] = [], osm: number[] = [];
    const index = g.index;
    const seenWays = new Set<number>();
    const sa: number[] = [], sb: number[] = [], slen: number[] = [], sfwd: number[] = [], sbwd: number[] = [], sfoot: number[] = [];
    let vmax = walkSpeed;

    for (const r of roads) {
      const local = new Map<number, number>();
      for (let i = 0; i < r.nodeIds.length; i++) local.set(r.nodeIds[i], i);
      const gid = (osmId: number): number => {
        let k = index.get(osmId);
        if (k === undefined) {
          const li = local.get(osmId)!;
          k = lngA.length;
          index.set(osmId, k);
          lngA.push(r.nodeLng[li]);
          latA.push(r.nodeLat[li]);
          osm.push(osmId);
        }
        return k;
      };
      for (let w = 0; w < r.wayCount; w++) {
        const id = r.wayIds[w];
        if (seenWays.has(id)) continue;
        seenWays.add(id);
        const flags = r.wayFlags[w];
        const speed = r.waySpeed[w];
        const car = (flags & WAY.CAR) !== 0;
        const foot = (flags & WAY.FOOT) !== 0;
        if (!car && !foot) continue;
        const fwdOk = car && !(flags & WAY.ONEWAY_REV);
        const bwdOk = car && !(flags & WAY.ONEWAY);
        if (car && speed > vmax) vmax = speed;
        for (let k = r.wayNodeStart[w]; k < r.wayNodeStart[w + 1] - 1; k++) {
          const a = gid(r.wayNodes[k]);
          const b = gid(r.wayNodes[k + 1]);
          if (a === b) continue;
          const len = Math.max(0.1, fastDist(lngA[a], latA[a], lngA[b], latA[b]));
          sa.push(a);
          sb.push(b);
          slen.push(len);
          sfwd.push(fwdOk ? len / speed : -1);
          sbwd.push(bwdOk ? len / speed : -1);
          sfoot.push(foot ? 1 : 0);
        }
      }
    }

    const N = lngA.length;
    const S = sa.length;
    g.nodeCount = N;
    g.segmentCount = S;
    g.lng = Float64Array.from(lngA);
    g.lat = Float64Array.from(latA);
    g.osmIds = Float64Array.from(osm);
    g.maxDriveSpeed = vmax;

    const deg = new Uint32Array(N + 1);
    for (let s = 0; s < S; s++) {
      deg[sa[s]]++;
      deg[sb[s]]++;
    }
    const start = new Uint32Array(N + 1);
    for (let i = 0; i < N; i++) start[i + 1] = start[i] + deg[i];
    const fill = start.slice(0, N);
    const E = start[N];
    const to = new Int32Array(E), len = new Float32Array(E), cw = new Float32Array(E), cd = new Float32Array(E);
    const nodeFoot = new Uint8Array(N);
    for (let s = 0; s < S; s++) {
      const a = sa[s], b = sb[s], L = slen[s];
      const walk = sfoot[s] ? L / walkSpeed : Infinity;
      if (sfoot[s]) {
        nodeFoot[a] = 1;
        nodeFoot[b] = 1;
      }
      let e = fill[a]++;
      to[e] = b;
      len[e] = L;
      cw[e] = walk;
      cd[e] = sfwd[s] >= 0 ? sfwd[s] : walk;
      e = fill[b]++;
      to[e] = a;
      len[e] = L;
      cw[e] = walk;
      cd[e] = sbwd[s] >= 0 ? sbwd[s] : walk;
    }
    g.adjStart = start;
    g.adjTo = to;
    g.adjLen = len;
    g.costWalk = cw;
    g.costDrive = cd;

    // Weakly connected components. Buildings snap to any town-sized one (each town's own streets,
    // whether or not the streets between towns are loaded), never to a stray driveway or path.
    const comp = new Int32Array(N).fill(-1);
    const sizes: number[] = [];
    const stack = new Int32Array(N);
    let nc = 0, bestSize = 0, best = -1;
    for (let i = 0; i < N; i++) {
      if (comp[i] >= 0) continue;
      let sp = 0, size = 0;
      stack[sp++] = i;
      comp[i] = nc;
      while (sp) {
        const u = stack[--sp];
        size++;
        for (let e = start[u]; e < start[u + 1]; e++) {
          const v = to[e];
          if (comp[v] < 0 && (cw[e] < Infinity || cd[e] < Infinity)) {
            comp[v] = nc;
            stack[sp++] = v;
          }
        }
      }
      if (size > bestSize) {
        bestSize = size;
        best = nc;
      }
      sizes.push(size);
      nc++;
    }
    g.comp = comp;
    g.compSize = Int32Array.from(sizes);
    g.largest = best;
    g.componentCount = nc;

    if (N) {
      let latSum = 0;
      for (let i = 0; i < N; i++) latSum += g.lat[i];
      const grid = new GridIndex(0.002, latSum / N);
      for (let i = 0; i < N; i++) if (nodeFoot[i] && g.compSize[comp[i]] >= MAIN_COMPONENT) grid.insert(i, g.lng[i], g.lat[i]);
      g.grid = grid;
    }
    return g;
  }

  /** Is this node on a town's street network (not a stray fragment)? */
  isMain(k: number) {
    return k >= 0 && k < this.nodeCount && this.compSize[this.comp[k]] >= MAIN_COMPONENT;
  }

  /** Nearest node pedestrians can reach on a town's street network, or -1. */
  nearestNode(lng: number, lat: number, maxM = 1500): number {
    if (!this.grid) return -1;
    return this.grid.nearest(lng, lat, maxM);
  }

  cost(mode: Mode): Float32Array {
    return mode === MODE.DRIVE ? this.costDrive : this.costWalk;
  }

  vmax(mode: Mode, walkSpeed: number): number {
    return mode === MODE.DRIVE ? this.maxDriveSpeed : walkSpeed;
  }
}
