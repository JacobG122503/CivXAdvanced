/**
 * The growing world: a registry of regions on a grid, which of them are ACTIVE, which super-tiles
 * of the inter-city network are loaded, and where migrants can go.
 *
 * Promotion: regions under a close camera, pinned regions, and the followed person's region
 * (and their migration destination) become ACTIVE, up to maxActiveRegions.
 * Demotion: an ACTIVE region nobody wants for a few seconds collapses back to AGGREGATE.
 */
import { CONFIG } from '../config';
import { fastDist, Grid } from '../shared/geo';
import type { BBox, Places } from '../shared/types';
import { regionPop } from '../sim/aggregate';
import type { Sim } from '../sim/sim';
import { Region } from './region';

export interface View {
  bbox: BBox;
  zoom: number;
  center: [number, number];
}

export class RegionManager {
  readonly grid = new Grid(CONFIG.regionSizeDeg);
  readonly tileGrid = new Grid(CONFIG.superTileDeg);
  private bucketGrid = new Grid(0.5);
  private map = new Map<number, Region>();
  private buckets = new Map<number, number[]>();
  private bucketed = new Set<number>();
  private candCache = new Map<number, { version: number; list: { id: number; km: number }[] }>();
  tilesLoaded = new Set<number>();
  tilesRequested = new Set<number>();
  placesApplied = new Set<number>();
  tileOutstanding: number | null = null;
  /** Bumped whenever capacities change, so destination lists are recomputed. */
  version = 0;
  view: View | null = null;

  constructor(private sim: Sim) {}

  get(id: number) {
    return this.map.get(id);
  }
  all() {
    return this.map.values();
  }
  get size() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
    this.buckets.clear();
    this.bucketed.clear();
    this.candCache.clear();
    this.tilesLoaded.clear();
    this.tilesRequested.clear();
    this.placesApplied.clear();
    this.tileOutstanding = null;
    this.lastPrefetch = '';
    this.activeList = null;
    this.version++;
  }

  getOrCreate(id: number): Region {
    let r = this.map.get(id);
    if (!r) {
      r = new Region(id, this.grid.bbox(id));
      this.map.set(id, r);
    }
    return r;
  }

  at(lng: number, lat: number): Region {
    return this.getOrCreate(this.grid.idOf(lng, lat));
  }

  private activeList: Region[] | null = null;
  /** The ACTIVE regions (cached; call activeChanged() after changing a region's state). */
  active(): Region[] {
    if (!this.activeList) {
      this.activeList = [];
      for (const r of this.map.values()) if (r.state === 'ACTIVE') this.activeList.push(r);
    }
    return this.activeList;
  }
  activeChanged() {
    this.activeList = null;
  }

  /** Index a region as a possible migration destination once it has capacity. */
  touchCapacity(r: Region) {
    this.version++;
    if (this.bucketed.has(r.id) || r.homeCap <= 0) return;
    this.bucketed.add(r.id);
    const b = this.bucketGrid.idOf(r.placeLng, r.placeLat);
    let arr = this.buckets.get(b);
    if (!arr) this.buckets.set(b, (arr = []));
    arr.push(r.id);
  }

  /** Does the inter-city network reach this region? */
  connected(r: Region): boolean {
    const ic = this.sim.interCity;
    if (r.hubVersion !== ic.version) {
      r.hub = ic.nearestNode(r.placeLng, r.placeLat, 6000);
      r.hubVersion = ic.version;
    }
    return r.hub >= 0;
  }

  /** Spread each place's estimated population over the regions it covers, as capacity estimates. */
  addPlaces(tileId: number, places: Places) {
    if (this.placesApplied.has(tileId)) return;
    this.placesApplied.add(tileId);
    const E = CONFIG.estimate;
    const touched = new Set<Region>();
    for (let i = 0; i < places.count; i++) {
      const P = places.pop[i];
      const lng = places.lng[i], lat = places.lat[i];
      const rKm = Math.max(0.4, Math.min(25, 0.6 * Math.sqrt(P / 1000)));
      const dLat = rKm / 110.54, dLng = rKm / (111.32 * Math.cos((lat * Math.PI) / 180));
      const share = new Map<number, number>();
      let total = 0;
      const S = 9;
      for (let a = 0; a < S; a++)
        for (let b = 0; b < S; b++) {
          const u = (a + 0.5) / S * 2 - 1, v = (b + 0.5) / S * 2 - 1;
          if (u * u + v * v > 1) continue;
          const id = this.grid.idOf(lng + u * dLng, lat + v * dLat);
          share.set(id, (share.get(id) ?? 0) + 1);
          total++;
        }
      for (const [id, cnt] of share) {
        const r = this.getOrCreate(id);
        if (r.capKnown) continue;
        const f = cnt / total;
        r.homeCap += (P / E.personsPerHousehold) * f;
        r.jobCap += P * E.jobsPerPerson * f;
        r.schoolCap += P * E.seatsPerPerson * f;
        touched.add(r);
      }
      const home = this.getOrCreate(this.grid.idOf(lng, lat));
      if (P > home.placePop) {
        home.placePop = P;
        home.placeName = places.names[i];
        home.placeLng = lng;
        home.placeLat = lat;
      }
    }
    for (const r of touched) this.touchCapacity(r);
    this.version++;
  }

  /** Destinations within the migration radius: the nearest few hundred plus the biggest. */
  candidatesFor(r: Region): { id: number; km: number }[] {
    const c = this.candCache.get(r.id);
    if (c && c.version === this.version) return c.list;
    const rad = CONFIG.migration.radiusKm;
    const lng = r.placeLng, lat = r.placeLat;
    const dLat = rad / 110.54, dLng = rad / (111.32 * Math.cos((lat * Math.PI) / 180));
    const all: { id: number; km: number; cap: number }[] = [];
    for (const b of this.bucketGrid.cellsIn([lng - dLng, lat - dLat, lng + dLng, lat + dLat], 400)) {
      const ids = this.buckets.get(b);
      if (!ids) continue;
      for (const id of ids) {
        if (id === r.id) continue;
        const q = this.map.get(id)!;
        const km = fastDist(lng, lat, q.placeLng, q.placeLat) / 1000;
        if (km <= rad) all.push({ id, km, cap: q.homeCap });
      }
    }
    all.sort((a, b) => a.km - b.km);
    const near = all.slice(0, 250);
    const big = all.slice(250).sort((a, b) => b.cap - a.cap).slice(0, 30);
    const list = [...near, ...big].map(({ id, km }) => ({ id, km }));
    this.candCache.set(r.id, { version: this.version, list });
    return list;
  }

  /** Regions that should be ACTIVE right now. */
  desired(): Set<number> {
    const want = new Set<number>();
    for (const r of this.map.values()) if (r.pinned) want.add(r.id);
    const sim = this.sim;
    if (sim.followId != null) {
      const p = sim.persons.get(sim.followId);
      if (p) {
        want.add(this.grid.idOf(p.x, p.y));
        if (p.migrationTargetRegion != null) want.add(p.migrationTargetRegion);
      }
    }
    const v = this.view;
    if (v && v.zoom >= CONFIG.activateZoom) {
      const cells = this.grid.cellsIn(v.bbox, 60);
      cells.sort((a, b) => {
        const ca = this.grid.center(a), cb = this.grid.center(b);
        return fastDist(v.center[0], v.center[1], ca[0], ca[1]) - fastDist(v.center[0], v.center[1], cb[0], cb[1]);
      });
      for (const id of cells) {
        if (want.size >= CONFIG.maxActiveRegions) break;
        want.add(id);
      }
    }
    return want;
  }

  /** Promote / demote regions. Called about once a second with real time in ms. */
  update(nowMs: number) {
    if (!this.sim.started) return;
    const want = this.desired();
    for (const id of want) {
      const r = this.getOrCreate(id);
      r.lastWanted = nowMs;
      if (!r.detail && !r.loading && nowMs >= this.retryAt(r)) {
        r.loading = true;
        this.sim.post({ type: 'needRegion', id, bbox: r.bbox, label: r.label });
      }
    }
    for (const r of this.map.values()) {
      if (want.has(r.id) || nowMs - r.lastWanted <= CONFIG.demoteGraceSec * 1000) continue;
      if (r.state === 'ACTIVE') this.sim.deactivateRegion(r);
      else if (r.loading && !r.detail) {
        // Nobody needs it any more: drop the request (a download already running is discarded on arrival).
        r.loading = false;
        this.sim.post({ type: 'regionDeactivated', id: r.id });
      }
    }
    this.frontier();
    if (nowMs >= this.nextPrefetch) {
      this.nextPrefetch = nowMs + 4000;
      this.prefetch(want);
    }
  }

  private nextPrefetch = 0;
  private lastPrefetch = '';
  /**
   * Regions to download ahead of need, nearest first: the ring around everything active, the
   * cells under a mid-zoom view, and towns within reach. They go to the cache, so a later
   * activation (zooming out, panning, following someone) loads from disk.
   */
  prefetch(want: Set<number>) {
    const g = this.grid;
    const ids = new Set<number>();
    const add = (id: number) => {
      if (want.has(id)) return;
      const r = this.map.get(id);
      if (r && (r.detail || r.loading)) return;
      ids.add(id);
    };
    const anchors: [number, number][] = [];
    for (const id of want) {
      const [ix, iy] = g.cellOf(id);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(g.idAt(ix + dx, iy + dy));
      anchors.push(g.center(id));
    }
    const v = this.view;
    if (v) {
      anchors.push(v.center);
      if (v.zoom >= CONFIG.activateZoom - 2.5) for (const id of g.cellsIn(v.bbox, 80)) add(id);
    }
    const P = CONFIG.prefetch;
    for (const r of this.map.values()) {
      if (r.placePop < P.minTownPop) continue;
      for (const [x, y] of anchors)
        if (fastDist(x, y, r.placeLng, r.placeLat) <= P.townKm * 1000) {
          add(r.id);
          break;
        }
    }
    const c = v?.center ?? anchors[0];
    if (!c) return;
    const list = [...ids]
      .map((id) => ({ id, d: fastDist(c[0], c[1], ...g.center(id)) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, P.max)
      .map(({ id }) => id);
    const key = list.join(',');
    if (key === this.lastPrefetch) return;
    this.lastPrefetch = key;
    this.sim.post({ type: 'prefetch', regions: list.map((id) => ({ id, bbox: g.bbox(id) })) });
  }

  private failed = new Map<number, number>();
  retryAt(r: Region) {
    return this.failed.get(r.id) ?? 0;
  }
  loadFailed(id: number, nowMs: number) {
    const r = this.map.get(id);
    if (r) r.loading = false;
    this.failed.set(id, nowMs + 60000);
  }

  /** Load inter-city super-tiles around wherever people are (one request at a time). */
  frontier() {
    if (this.tileOutstanding != null) return;
    const f = CONFIG.tileFrontierDeg;
    // Nearest populated places first, so the network grows outward from the people.
    for (const r of this.map.values()) {
      if (!(r.state === 'ACTIVE' || r.loading || (r.everPopulated && regionPop(r) > 0))) continue;
      const b = r.bbox;
      for (const t of this.tileGrid.cellsIn([b[0] - f, b[1] - f, b[2] + f, b[3] + f])) {
        if (this.tilesLoaded.has(t) || this.tilesRequested.has(t) || (this.tileRetry.get(t) ?? 0) > performance.now()) continue;
        this.tilesRequested.add(t);
        this.tileOutstanding = t;
        this.sim.post({ type: 'needTile', id: t, bbox: this.tileGrid.bbox(t) });
        return;
      }
    }
  }

  tileArrived(id: number) {
    this.tilesLoaded.add(id);
    if (this.tileOutstanding === id) this.tileOutstanding = null;
  }
  private tileRetry = new Map<number, number>();
  tileFailed(id: number) {
    this.tilesRequested.delete(id);
    this.tileRetry.set(id, performance.now() + 120000);
    if (this.tileOutstanding === id) this.tileOutstanding = null;
  }
}
