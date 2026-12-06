/**
 * The growing world: a registry of regions on a grid, which of them are ACTIVE, which super-tiles
 * of the inter-city network are loaded, and where migrants can go.
 *
 * Promotion: every town with people under the view (from far out), every region under a close
 * camera, pinned regions, and the followed person's region (and their migration destination)
 * become ACTIVE, nearest the middle of the view first, as far as memory allows.
 * Demotion: an ACTIVE region nobody wants for a few seconds collapses back to AGGREGATE.
 */
import { CONFIG } from '../config';
import { fastDist, Grid } from '../shared/geo';
import type { BBox, Places } from '../shared/types';
import type { Rng } from '../sim/rng';
import type { Sim } from '../sim/sim';
import type { Gazetteer } from './gazetteer';
import { EST, Region } from './region';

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
  private candCache = new Map<number, { stamp: number; list: { id: number; km: number }[] }>();
  /** Bumped per bucket when a region joins it, so candidate lists only refresh when their area changes. */
  private bucketVer = new Map<number, number>();
  tilesLoaded = new Set<number>();
  tilesRequested = new Set<number>();
  placesApplied = new Set<number>();
  /** Gazetteer cities whose capacity has been estimated. */
  citiesApplied = new Set<number>();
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
    this.bucketVer.clear();
    this.candCache.clear();
    this.tilesLoaded.clear();
    this.tilesRequested.clear();
    this.placesApplied.clear();
    this.citiesApplied.clear();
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
    this.bucketVer.set(b, (this.bucketVer.get(b) ?? 0) + 1);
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

  /**
   * Spread a place's population over the grid cells it covers, as capacity estimates (for cells
   * not measured from real buildings). Returns the cells touched.
   */
  private spread(lng: number, lat: number, P: number, apply: (r: Region, share: number) => void) {
    const rKm = Math.max(0.4, Math.min(25, 0.6 * Math.sqrt(P / 1000)));
    const dLat = rKm / 110.54, dLng = rKm / (111.32 * Math.cos((lat * Math.PI) / 180));
    const share = new Map<number, number>();
    let total = 0;
    const S = 9;
    for (let a = 0; a < S; a++)
      for (let b = 0; b < S; b++) {
        const u = ((a + 0.5) / S) * 2 - 1, v = ((b + 0.5) / S) * 2 - 1;
        if (u * u + v * v > 1) continue;
        const id = this.grid.idOf(lng + u * dLng, lat + v * dLat);
        share.set(id, (share.get(id) ?? 0) + 1);
        total++;
      }
    for (const [id, cnt] of share) apply(this.getOrCreate(id), cnt / total);
  }

  private nameCell(lng: number, lat: number, P: number, name: string) {
    const home = this.getOrCreate(this.grid.idOf(lng, lat));
    if (P > home.placePop) {
      home.placePop = P;
      home.placeName = name;
      home.placeLng = lng;
      home.placeLat = lat;
      home.town = undefined;
    }
  }

  /** Estimate capacities from the places of an inter-city tile (they replace rougher city estimates). */
  addPlaces(tileId: number, places: Places) {
    if (this.placesApplied.has(tileId)) return;
    this.placesApplied.add(tileId);
    const E = CONFIG.estimate;
    const touched = new Set<Region>();
    for (let i = 0; i < places.count; i++) {
      const P = places.pop[i];
      this.spread(places.lng[i], places.lat[i], P, (r, f) => {
        if (r.capKnown) return;
        if (r.est === EST.CITY) {
          r.homeCap = r.jobCap = r.schoolCap = 0;
        }
        r.est = EST.PLACES;
        r.homeCap += (P / E.personsPerHousehold) * f;
        r.jobCap += P * E.jobsPerPerson * f;
        r.schoolCap += P * E.seatsPerPerson * f;
        touched.add(r);
      });
      this.nameCell(places.lng[i], places.lat[i], P, places.names[i]);
    }
    for (const r of touched) this.touchCapacity(r);
    this.version++;
  }

  /**
   * The region a mover settles in when heading for gazetteer city i: a cell somewhere across the
   * city's extent. A cell never estimated before gets its share of the city's population as
   * capacity (only cells people actually move to are created).
   */
  cityRegion(g: Gazetteer, i: number, rng: Rng): Region {
    const lng = g.lng[i], lat = g.lat[i], P = g.pop[i];
    const rKm = Math.max(0.4, Math.min(25, 0.6 * Math.sqrt(P / 1000)));
    const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
    const cellKm2 = CONFIG.regionSizeDeg * kx * CONFIG.regionSizeDeg * 110.54;
    const share = Math.min(1, cellKm2 / (Math.PI * rKm * rKm));
    if (!this.citiesApplied.has(i)) {
      this.citiesApplied.add(i);
      this.nameCell(lng, lat, P, g.names[i]);
    }
    let fallback: Region | null = null;
    for (let k = 0; k < 6; k++) {
      const d = k === 0 && rng.chance(0.3) ? 0 : rKm * Math.sqrt(rng.next()) * 0.85;
      const a = rng.next() * Math.PI * 2;
      const r = this.getOrCreate(this.grid.idOf(lng + (Math.cos(a) * d) / kx, lat + (Math.sin(a) * d) / 110.54));
      if (!r.capKnown && r.est === EST.NONE) {
        const E = CONFIG.estimate;
        r.est = EST.CITY;
        r.homeCap = (P / E.personsPerHousehold) * share;
        r.jobCap = P * E.jobsPerPerson * share;
        r.schoolCap = P * E.seatsPerPerson * share;
        this.touchCapacity(r);
      }
      if (!r.placeName && !r.town) r.town = g.names[i];
      fallback ??= r;
      if (r.vacancy >= 1) return r;
    }
    return fallback!;
  }

  /** Destinations within the migration radius: the nearest few hundred plus the biggest. */
  candidatesFor(r: Region): { id: number; km: number }[] {
    const rad = CONFIG.migration.radiusKm;
    const lng = r.placeLng, lat = r.placeLat;
    const dLat = rad / 110.54, dLng = rad / (111.32 * Math.cos((lat * Math.PI) / 180));
    const cells = this.bucketGrid.cellsIn([lng - dLng, lat - dLat, lng + dLng, lat + dLat], 400);
    let stamp = 0;
    for (const b of cells) stamp += this.bucketVer.get(b) ?? 0;
    const c = this.candCache.get(r.id);
    if (c && c.stamp === stamp) return c.list;
    const all: { id: number; km: number; cap: number }[] = [];
    for (const b of cells) {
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
    this.candCache.set(r.id, { stamp, list });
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
        // Where they are, their town, and everywhere their day takes them: they're seen all the way.
        want.add(this.grid.idOf(p.x, p.y));
        if (p.regionId != null) want.add(p.regionId);
        if (p.migrationTargetRegion != null) want.add(p.migrationTargetRegion);
        for (const id of [p.at, p.workId, p.schoolId, p.leisureId, p.homeId]) {
          if (id == null) continue;
          const r = sim.buildings.get(id)?.regionId ?? sim.ghosts.get(id)?.r;
          if (r != null) want.add(r);
        }
      }
    }
    const v = this.view;
    if (v && v.zoom >= CONFIG.peopleZoom) {
      // Everyone in sight: every town with people (or where people from them work and study) under
      // the view, and close in every cell under it.
      const [x0, y0, x1, y1] = v.bbox;
      const cand = new Set<number>();
      if (v.zoom >= CONFIG.activateZoom) for (const id of this.grid.cellsIn(v.bbox, 400)) cand.add(id);
      for (const r of this.map.values()) {
        if (!(r.occHomes > 0 || r.residents > 0 || this.workplaces.has(r.id))) continue;
        const b = r.bbox;
        if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
        cand.add(r.id);
      }
      const list = [...cand].map((id) => {
        const c = this.grid.center(id);
        return { id, d: fastDist(v.center[0], v.center[1], c[0], c[1]) };
      });
      list.sort((a, b) => a.d - b.d);
      let budget = CONFIG.activeBuildings;
      for (const id of want) budget -= this.cost(id);
      for (const { id } of list) {
        if (want.has(id)) continue;
        const c = this.cost(id);
        if (c > budget) break;
        budget -= c;
        want.add(id);
      }
    }
    return want;
  }

  /**
   * After a jump the clock waits until the camera has arrived and every region wanted there is in
   * (or its download failed and waits for a retry).
   */
  private releaseHold(want: Set<number>, nowMs: number) {
    const s = this.sim;
    if (!s.loadHold) return;
    const t = nowMs - s.loadHold;
    if (t < 2500) return;
    for (const id of want) {
      const r = this.map.get(id);
      if (!r?.detail && !((this.failed.get(id) ?? 0) > nowMs) && t < 180000) return;
    }
    s.loadHold = 0;
  }

  /** Buildings a region holds when loaded (a guess until it has been). */
  private cost(id: number) {
    const r = this.map.get(id);
    return r?.bCount || 2500;
  }

  /** Regions where awake people work or study, in buildings not loaded now. */
  private workplaces = new Set<number>();
  private workplacesAt = 0;
  private findWorkplaces(nowMs: number) {
    if (nowMs < this.workplacesAt) return;
    this.workplacesAt = nowMs + 5000;
    const s = this.sim;
    this.workplaces.clear();
    for (const p of s.awake) {
      if (p.workId != null && !s.buildings.has(p.workId)) {
        const g = s.ghosts.get(p.workId);
        if (g) this.workplaces.add(g.r);
      }
      if (p.schoolId != null && !s.buildings.has(p.schoolId)) {
        const g = s.ghosts.get(p.schoolId);
        if (g) this.workplaces.add(g.r);
      }
    }
  }

  /** Promote / demote regions. Called about once a second with real time in ms. */
  update(nowMs: number) {
    if (!this.sim.started) return;
    this.findWorkplaces(nowMs);
    const want = this.desired();
    for (const id of want) {
      const r = this.getOrCreate(id);
      r.lastWanted = nowMs;
      if (!r.detail && !r.loading && nowMs >= this.retryAt(r)) {
        r.loading = true;
        this.sim.post({ type: 'needRegion', id, bbox: r.bbox, label: r.label });
      }
    }
    const drop: Region[] = [];
    for (const r of this.map.values()) {
      if (want.has(r.id) || nowMs - r.lastWanted <= CONFIG.demoteGraceSec * 1000) continue;
      if (r.state === 'ACTIVE') drop.push(r);
      else if (r.loading && !r.detail) {
        // Nobody needs it any more: drop the request (a download already running is discarded on arrival).
        r.loading = false;
        this.sim.post({ type: 'regionDeactivated', id: r.id });
      }
    }
    this.sim.deactivateRegions(drop);
    this.releaseHold(want, nowMs);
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
      // Every town where people live: going to anyone there loads from disk.
      if (r.occHomes > 0 || r.residents > 0) {
        add(r.id);
        continue;
      }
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
      if (!(r.state === 'ACTIVE' || r.loading || (r.everPopulated && r.residents > 0))) continue;
      const b = r.bbox;
      for (const t of this.tileGrid.cellsIn([b[0] - f, b[1] - f, b[2] + f, b[3] + f])) {
        if (this.tilesLoaded.has(t) || this.tilesRequested.has(t) || (this.tileRetry.get(t) ?? 0) > performance.now()) continue;
        this.tilesRequested.add(t);
        this.tileOutstanding = t;
        this.sim.post({ type: 'needTile', id: t, bbox: this.tileGrid.bbox(t) });
        return;
      }
    }
    // Then the major roads under every drive off the map they don't reach yet, nearest the view
    // first, so every car between towns is on a road.
    const c = this.view?.center;
    let best = -1, bd = Infinity;
    for (const hh of this.sim.transit) {
      const legs = hh.plan?.legs;
      if (!legs) continue;
      for (const l of legs) {
        if (!l.hidden || !l.raw) continue;
        const a = l.raw[0], b = l.raw[l.raw.length - 1];
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / 0.2));
        for (let i = 0; i <= n; i++) {
          const x = a[0] + ((b[0] - a[0]) * i) / n, y = a[1] + ((b[1] - a[1]) * i) / n;
          const t = this.tileGrid.idOf(x, y);
          if (this.tilesLoaded.has(t) || this.tilesRequested.has(t) || (this.tileRetry.get(t) ?? 0) > performance.now()) continue;
          const d = c ? fastDist(c[0], c[1], x, y) : 0;
          if (d < bd) {
            bd = d;
            best = t;
          }
        }
      }
    }
    if (best >= 0) {
      this.tilesRequested.add(best);
      this.tileOutstanding = best;
      this.sim.post({ type: 'needTile', id: best, bbox: this.tileGrid.bbox(best) });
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
