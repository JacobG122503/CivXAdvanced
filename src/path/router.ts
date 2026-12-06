/**
 * Local street routing service, living in the sim worker next to the graph it searches
 * (so the graph is never copied). Requests are queued and processed under a per-iteration
 * time budget; node-to-node results are cached, so repeated daily commutes are cache hits.
 */
import { CONFIG } from '../config';
import { fastDist } from '../shared/geo';
import { AStar } from './astar';
import { MODE, type Mode, type RoadGraph } from '../world/roadGraph';

/** A timed polyline: position at time t is interpolated between the points around cum[i] <= t. */
export interface Path {
  pts: Float64Array;
  /** Cumulative seconds at each point. */
  cum: Float64Array;
  total: number;
  /** Metres. */
  dist: number;
}

interface NodeRoute {
  nodes: Int32Array;
  cum: Float64Array;
}

export interface RouteJob {
  personId: number;
  from: [number, number];
  to: [number, number];
  srcNode: number;
  dstNode: number;
  mode: Mode;
  target: number;
}

/** What the router needs of the network of major roads between towns. */
export interface MajorRoads {
  nodeCount: number;
  version: number;
  lng: Float64Array;
  lat: Float64Array;
  osmIds: Float64Array;
  route(src: number, dst: number): Path | null;
}

export class Router {
  graph: RoadGraph | null = null;
  /** The major roads, for trips between towns whose streets don't meet on the map. */
  majorRoads: (() => MajorRoads) | null = null;
  private viaCache = new Map<string, Path | null>();
  private junctions: Map<number, number[]> | null = null;
  private junctionsFor = '';
  private astar: AStar | null = null;
  private cache = new Map<string, NodeRoute | null>();
  private queue: RouteJob[] = [];
  hits = 0;
  misses = 0;
  computed = 0;

  setGraph(g: RoadGraph | null) {
    this.graph = g;
    this.astar = g && g.nodeCount ? new AStar(g) : null;
    this.cache.clear();
    this.viaCache.clear();
    this.junctions = null;
  }

  get queued() {
    return this.queue.length;
  }

  enqueue(job: RouteJob) {
    this.queue.push(job);
  }

  /** Drop queued jobs for people who no longer need them. */
  filterQueue(keep: (j: RouteJob) => boolean) {
    this.queue = this.queue.filter(keep);
  }

  /** Resolve queued jobs: cache hits always, fresh searches until the budget runs out. */
  process(budgetMs: number, done: (job: RouteJob, path: Path | null) => void) {
    const t0 = performance.now();
    let i = 0;
    for (; i < this.queue.length; i++) {
      const j = this.queue[i];
      const key = this.key(j.srcNode, j.dstNode, j.mode);
      if (!this.cache.has(key) && performance.now() - t0 > budgetMs) break;
      done(j, this.route(j.from, j.srcNode, j.dstNode, j.to, j.mode));
    }
    if (i) this.queue.splice(0, i);
  }

  private key(a: number, b: number, mode: Mode) {
    return `${mode}:${a}:${b}`;
  }

  /** Node-to-node route (cached), falling back from driving to walking. */
  nodeRoute(src: number, dst: number, mode: Mode): NodeRoute | null {
    const g = this.graph;
    if (!g || !this.astar || src < 0 || dst < 0) return null;
    const key = this.key(src, dst, mode);
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      this.hits++;
      // Refresh LRU position.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    this.misses++;
    let res: NodeRoute | null = null;
    if (src === dst) res = { nodes: Int32Array.of(src), cum: Float64Array.of(0) };
    else {
      this.computed++;
      res = this.astar.search(src, dst, g.cost(mode), g.vmax(mode, CONFIG.walkSpeed));
      if (!res && mode === MODE.DRIVE) res = this.astar.search(src, dst, g.costWalk, CONFIG.walkSpeed);
    }
    this.cache.set(key, res);
    if (this.cache.size > CONFIG.routeCacheSize) this.cache.delete(this.cache.keys().next().value!);
    return res;
  }

  /**
   * Full door-to-door path: walk from `from` to the source node, route, walk to `to`. Between two
   * towns whose streets aren't joined on the map: their streets to the major roads, those roads,
   * and the other town's streets to the door.
   */
  route(from: [number, number], src: number, dst: number, to: [number, number], mode: Mode): Path | null {
    const g = this.graph;
    if (g && src >= 0 && dst >= 0 && g.comp[src] !== g.comp[dst]) return this.viaMajorRoads(from, src, dst, to, mode);
    return this.direct(from, src, dst, to, mode);
  }

  /** Junctions of the major roads on each street network, by component. */
  private junctionsOf(g: RoadGraph, ic: MajorRoads) {
    const tag = `${ic.version}`;
    if (this.junctions && this.junctionsFor === tag) return this.junctions;
    const m = new Map<number, number[]>();
    for (let i = 0; i < ic.nodeCount; i++) {
      const k = g.index.get(ic.osmIds[i]);
      if (k === undefined || !g.isMain(k)) continue;
      let l = m.get(g.comp[k]);
      if (!l) m.set(g.comp[k], (l = []));
      l.push(i);
    }
    this.junctions = m;
    this.junctionsFor = tag;
    this.viaCache.clear();
    return m;
  }

  private viaMajorRoads(from: [number, number], src: number, dst: number, to: [number, number], mode: Mode): Path | null {
    const g = this.graph!;
    const ic = this.majorRoads?.();
    if (!ic || !ic.nodeCount) return null;
    const J = this.junctionsOf(g, ic);
    const key = `${mode}:${src}:${dst}`;
    let core = this.viaCache.get(key);
    if (core === undefined) {
      core = null;
      const A = J.get(g.comp[src]), B = J.get(g.comp[dst]);
      if (A && B) {
        const sx = g.lng[src], sy = g.lat[src], dx = g.lng[dst], dy = g.lat[dst];
        let x = -1, xs = Infinity;
        for (const i of A) {
          const c = fastDist(sx, sy, ic.lng[i], ic.lat[i]) + fastDist(ic.lng[i], ic.lat[i], dx, dy);
          if (c < xs) [xs, x] = [c, i];
        }
        let y = -1, ys = Infinity;
        for (const i of B) {
          const c = fastDist(ic.lng[x], ic.lat[x], ic.lng[i], ic.lat[i]) + fastDist(ic.lng[i], ic.lat[i], dx, dy);
          if (c < ys) [ys, y] = [c, i];
        }
        const mid = ic.route(x, y);
        const lx = g.index.get(ic.osmIds[x])!, ly = g.index.get(ic.osmIds[y])!;
        const a = mid && this.direct([g.lng[src], g.lat[src]], src, lx, [ic.lng[x], ic.lat[x]], mode);
        const b = mid && a && this.direct([ic.lng[y], ic.lat[y]], ly, dst, [g.lng[dst], g.lat[dst]], mode);
        if (mid && a && b) core = joinPaths([a, mid, b], 15);
      }
      this.viaCache.set(key, core);
      if (this.viaCache.size > 4000) this.viaCache.delete(this.viaCache.keys().next().value!);
    }
    if (!core) return null;
    // On foot from the door to the street, and from the street to the door.
    const s = straightPath(from, [core.pts[0], core.pts[1]], CONFIG.walkSpeed);
    const n = core.cum.length;
    const e = straightPath([core.pts[(n - 1) * 2], core.pts[(n - 1) * 2 + 1]], to, CONFIG.walkSpeed);
    return joinPaths([s, core, e], CONFIG.walkSpeed);
  }

  /**
   * Onto the map from the major roads: from junction `x` along them to the door's town, then its
   * streets to the door.
   */
  fromJunction(x: number, dst: number, to: [number, number], mode: Mode): Path | null {
    const g = this.graph, ic = this.majorRoads?.();
    if (!g || !ic || x < 0 || x >= ic.nodeCount || dst < 0) return null;
    const B = this.junctionsOf(g, ic).get(g.comp[dst]);
    if (!B) return null;
    const key = `in:${mode}:${x}:${dst}`;
    let core = this.viaCache.get(key);
    if (core === undefined) {
      core = null;
      const dx = g.lng[dst], dy = g.lat[dst];
      let y = -1, ys = Infinity;
      for (const i of B) {
        const c = fastDist(ic.lng[x], ic.lat[x], ic.lng[i], ic.lat[i]) + fastDist(ic.lng[i], ic.lat[i], dx, dy);
        if (c < ys) [ys, y] = [c, i];
      }
      const mid = ic.route(x, y);
      const b = mid && this.direct([ic.lng[y], ic.lat[y]], g.index.get(ic.osmIds[y])!, dst, [dx, dy], mode);
      if (mid && b) core = joinPaths([mid, b], 15);
      this.viaCache.set(key, core);
    }
    if (!core) return null;
    const n = core.cum.length;
    return joinPaths([core, straightPath([core.pts[(n - 1) * 2], core.pts[(n - 1) * 2 + 1]], to, CONFIG.walkSpeed)], CONFIG.walkSpeed);
  }

  /** Off the map onto the major roads: the door's streets to them, then along them to junction `y`. */
  toJunction(from: [number, number], src: number, y: number, mode: Mode): Path | null {
    const g = this.graph, ic = this.majorRoads?.();
    if (!g || !ic || y < 0 || y >= ic.nodeCount || src < 0) return null;
    const A = this.junctionsOf(g, ic).get(g.comp[src]);
    if (!A) return null;
    const key = `out:${mode}:${src}:${y}`;
    let core = this.viaCache.get(key);
    if (core === undefined) {
      core = null;
      const sx = g.lng[src], sy = g.lat[src];
      let x = -1, xs = Infinity;
      for (const i of A) {
        const c = fastDist(sx, sy, ic.lng[i], ic.lat[i]) + fastDist(ic.lng[i], ic.lat[i], ic.lng[y], ic.lat[y]);
        if (c < xs) [xs, x] = [c, i];
      }
      const a = this.direct([sx, sy], src, g.index.get(ic.osmIds[x])!, [ic.lng[x], ic.lat[x]], mode);
      const mid = a && ic.route(x, y);
      if (a && mid) core = joinPaths([a, mid], 15);
      this.viaCache.set(key, core);
    }
    if (!core) return null;
    return joinPaths([straightPath(from, [core.pts[0], core.pts[1]], CONFIG.walkSpeed), core], CONFIG.walkSpeed);
  }

  private direct(from: [number, number], src: number, dst: number, to: [number, number], mode: Mode): Path | null {
    const g = this.graph;
    const nr = this.nodeRoute(src, dst, mode);
    if (!g || !nr) return null;
    const n = nr.nodes.length;
    const pts = new Float64Array((n + 2) * 2);
    const cum = new Float64Array(n + 2);
    pts[0] = from[0];
    pts[1] = from[1];
    const first = nr.nodes[0];
    const c0 = fastDist(from[0], from[1], g.lng[first], g.lat[first]) / CONFIG.walkSpeed;
    let dist = 0;
    for (let i = 0; i < n; i++) {
      const v = nr.nodes[i];
      pts[(i + 1) * 2] = g.lng[v];
      pts[(i + 1) * 2 + 1] = g.lat[v];
      cum[i + 1] = c0 + nr.cum[i];
      if (i) dist += fastDist(pts[i * 2], pts[i * 2 + 1], g.lng[v], g.lat[v]);
    }
    const last = nr.nodes[n - 1];
    const cEnd = fastDist(to[0], to[1], g.lng[last], g.lat[last]);
    pts[(n + 1) * 2] = to[0];
    pts[(n + 1) * 2 + 1] = to[1];
    cum[n + 1] = cum[n] + cEnd / CONFIG.walkSpeed;
    dist += cEnd + c0 * CONFIG.walkSpeed;
    return { pts, cum, total: cum[n + 1], dist };
  }
}

/** Position along a path at time t (seconds since departure). Returns the segment index used. */
export function pathPos(p: Path, t: number, out: Float64Array, o: number, hint = 0): number {
  const cum = p.cum;
  const n = cum.length;
  if (t <= 0) {
    out[o] = p.pts[0];
    out[o + 1] = p.pts[1];
    return 0;
  }
  if (t >= p.total) {
    out[o] = p.pts[(n - 1) * 2];
    out[o + 1] = p.pts[(n - 1) * 2 + 1];
    return n - 1;
  }
  let i = hint < n - 1 && cum[hint] <= t ? hint : 0;
  while (i < n - 2 && cum[i + 1] <= t) i++;
  const span = cum[i + 1] - cum[i];
  const f = span > 0 ? (t - cum[i]) / span : 1;
  out[o] = p.pts[i * 2] + (p.pts[i * 2 + 2] - p.pts[i * 2]) * f;
  out[o + 1] = p.pts[i * 2 + 1] + (p.pts[i * 2 + 3] - p.pts[i * 2 + 1]) * f;
  return i;
}

/** Join paths end to end (times shifted), optionally with straight connectors at `speed` between them. */
export function joinPaths(parts: Path[], gapSpeed: number): Path {
  const pts: number[] = [];
  const cum: number[] = [];
  let t = 0, dist = 0;
  for (const p of parts) {
    const n = p.cum.length;
    if (pts.length) {
      const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
      const gap = fastDist(lx, ly, p.pts[0], p.pts[1]);
      t += gap / gapSpeed;
      dist += gap;
    }
    for (let i = 0; i < n; i++) {
      pts.push(p.pts[i * 2], p.pts[i * 2 + 1]);
      cum.push(t + p.cum[i]);
    }
    t += p.total;
    dist += p.dist;
  }
  return { pts: Float64Array.from(pts), cum: Float64Array.from(cum), total: t, dist };
}

export function straightPath(a: [number, number], b: [number, number], speed: number): Path {
  const d = fastDist(a[0], a[1], b[0], b[1]);
  return { pts: Float64Array.of(a[0], a[1], b[0], b[1]), cum: Float64Array.of(0, d / speed), total: d / speed, dist: d };
}
