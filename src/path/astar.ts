/**
 * A* over a CSR graph with a per-entry cost array (seconds).
 * Heuristic: straight-line distance / fastest speed on the graph, which never overestimates,
 * so routes are optimal. Used for local streets and for the inter-city network.
 */
import type { CostGraph } from '../world/roadGraph';

export interface SearchResult {
  /** Node sequence from source to target. */
  nodes: Int32Array;
  /** Cumulative cost (s) at each node. */
  cum: Float64Array;
  expanded: number;
}

export class AStar {
  private g: Float64Array;
  private prev: Int32Array;
  private prevEntry: Int32Array;
  private seen: Uint32Array;
  private done: Uint32Array;
  private gen = 0;
  private hk = new Float64Array(1024);
  private hv = new Int32Array(1024);
  private hn = 0;
  private kx: number;

  constructor(private graph: CostGraph) {
    const n = graph.nodeCount;
    this.g = new Float64Array(n);
    this.prev = new Int32Array(n);
    this.prevEntry = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.done = new Uint32Array(n);
    let latSum = 0;
    for (let i = 0; i < n; i++) latSum += graph.lat[i];
    this.kx = Math.cos(((n ? latSum / n : 0) * Math.PI) / 180) * 111320;
  }

  search(src: number, dst: number, cost: Float32Array, vmax: number, maxExpand = 400000): SearchResult | null {
    const G = this.graph;
    if (src < 0 || dst < 0) return null;
    if (++this.gen === 0xffffffff) {
      this.seen.fill(0);
      this.done.fill(0);
      this.gen = 1;
    }
    const gen = this.gen;
    const lng = G.lng, lat = G.lat, start = G.adjStart, to = G.adjTo;
    const tx = lng[dst], ty = lat[dst];
    // Scale slightly below the true metric so the heuristic stays admissible despite the flat-earth approximation.
    const kx = (this.kx * 0.98) / vmax, ky = (110540 * 0.98) / vmax;
    const h = (i: number) => {
      const dx = (lng[i] - tx) * kx, dy = (lat[i] - ty) * ky;
      return Math.sqrt(dx * dx + dy * dy);
    };
    this.hn = 0;
    this.g[src] = 0;
    this.prev[src] = -1;
    this.seen[src] = gen;
    this.push(h(src), src);
    let expanded = 0;
    while (this.hn) {
      const u = this.pop();
      if (this.done[u] === gen) continue;
      this.done[u] = gen;
      if (u === dst) return this.reconstruct(src, dst, expanded);
      if (++expanded > maxExpand) return null;
      const gu = this.g[u];
      for (let e = start[u], end = start[u + 1]; e < end; e++) {
        const c = cost[e];
        if (c === Infinity) continue;
        const v = to[e];
        if (this.done[v] === gen) continue;
        const nv = gu + c;
        if (this.seen[v] !== gen || nv < this.g[v]) {
          this.seen[v] = gen;
          this.g[v] = nv;
          this.prev[v] = u;
          this.prevEntry[v] = e;
          this.push(nv + h(v), v);
        }
      }
    }
    return null;
  }

  private reconstruct(src: number, dst: number, expanded: number): SearchResult {
    let n = 1;
    for (let v = dst; v !== src; v = this.prev[v]) n++;
    const nodes = new Int32Array(n);
    const cum = new Float64Array(n);
    let i = n - 1;
    for (let v = dst; ; v = this.prev[v]) {
      nodes[i] = v;
      cum[i] = this.g[v];
      if (v === src) break;
      i--;
    }
    return { nodes, cum, expanded };
  }

  /** The directed adjacency entry used to reach each node on the last search (for edge geometry). */
  entryInto(node: number): number {
    return this.prevEntry[node];
  }

  // ---------- binary min-heap ----------
  private push(k: number, v: number) {
    if (this.hn === this.hk.length) {
      const nk = new Float64Array(this.hk.length * 2);
      nk.set(this.hk);
      this.hk = nk;
      const nv = new Int32Array(this.hv.length * 2);
      nv.set(this.hv);
      this.hv = nv;
    }
    const hk = this.hk, hv = this.hv;
    let i = this.hn++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hk[p] <= k) break;
      hk[i] = hk[p];
      hv[i] = hv[p];
      i = p;
    }
    hk[i] = k;
    hv[i] = v;
  }

  private pop(): number {
    const hk = this.hk, hv = this.hv;
    const top = hv[0];
    const n = --this.hn;
    if (n > 0) {
      const k = hk[n], v = hv[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && hk[c + 1] < hk[c]) c++;
        if (hk[c] >= k) break;
        hk[i] = hk[c];
        hv[i] = hv[c];
        i = c;
      }
      hk[i] = k;
      hv[i] = v;
    }
    return top;
  }
}
