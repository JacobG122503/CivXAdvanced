/**
 * Every deck.gl layer, built from typed arrays (never from per-frame JS object reads).
 * Region detail (footprints, roads) is held per region and dropped when the region is demoted.
 */
import { ArcLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type { RegionsMsg, SnapshotMsg } from '../shared/messages';
import type { RegionRenderPayload, TileRenderPayload } from '../shared/types';
import { lodFor } from './lod';
import { CONFIG } from '../config';

type RGBA = [number, number, number, number];

export const KIND_COLORS: RGBA[] = [
  [150, 150, 150, 55], // other
  [255, 196, 61, 150], // home
  [64, 156, 255, 170], // work
  [205, 95, 255, 185], // school
  [60, 225, 120, 170], // leisure
  [70, 200, 95, 70], // park
  [0, 210, 200, 165], // home + work
];
export const STAGE_COLORS: RGBA[] = [
  [255, 160, 215, 255],
  [255, 232, 80, 255],
  [255, 150, 40, 255],
  [80, 225, 255, 255],
  [195, 155, 255, 255],
];
export const STATE_COLORS: RGBA[] = [
  [255, 200, 80, 255], // home
  [255, 255, 255, 255], // commuting
  [70, 160, 255, 255], // work
  [205, 105, 255, 255], // school
  [80, 235, 120, 255], // leisure
  [120, 115, 175, 255], // sleeping
  [255, 70, 70, 255], // migrating
  [90, 90, 90, 255],
];
const ROAD_COLOR = (cls: number): RGBA =>
  cls <= 5 ? [255, 210, 120, 220] : cls <= 9 ? [255, 255, 255, 190] : cls <= 13 ? [225, 225, 225, 140] : [150, 255, 160, 110];

export interface Toggles {
  kinds: boolean[];
  roads: boolean;
  interCity: boolean;
  flows: boolean;
  markers: boolean;
  agents: boolean;
  colorBy: 'stage' | 'state';
}

interface RegionGfx {
  p: RegionRenderPayload;
  colors: Uint8Array;
  roadColors: Uint8Array;
}

export class RenderState {
  regions = new Map<number, RegionGfx>();
  tiles = new Map<number, TileRenderPayload>();
  snapshot: SnapshotMsg | null = null;
  agentColors = new Uint8Array(0);
  regionMsg: RegionsMsg | null = null;
  personPath: Float64Array | null = null;
  personPos: [number, number] | null = null;
  selectedBuilding: { coords: Float64Array } | null = null;
  route: { drive: Float64Array | null; walk: Float64Array | null; a: [number, number] | null; b: [number, number] | null } = {
    drive: null, walk: null, a: null, b: null,
  };
  toggles: Toggles = {
    kinds: [true, true, true, true, true, true, true],
    roads: false,
    interCity: true,
    flows: true,
    markers: true,
    agents: true,
    colorBy: 'stage',
  };
  zoom = 15;
  /** The chosen start point while picking where a world begins. */
  pick: [number, number] | null = null;
  private version = 0;

  addRegion(p: RegionRenderPayload) {
    const roadColors = new Uint8Array((p.roadCoords.length / 2) * 4);
    for (let w = 0; w < p.roadCount; w++) {
      const c = ROAD_COLOR(p.roadClass[w]);
      for (let v = p.roadStart[w]; v < p.roadStart[w + 1]; v++) roadColors.set(c, v * 4);
    }
    this.regions.set(p.regionId, { p, colors: this.buildingColors(p), roadColors });
    this.version++;
  }
  removeRegion(id: number) {
    this.regions.delete(id);
    this.version++;
  }
  clearAll() {
    this.regions.clear();
    this.tiles.clear();
    this.snapshot = null;
    this.regionMsg = null;
    this.personPath = null;
    this.selectedBuilding = null;
    this.version++;
  }

  /** Binary polygon attributes are per vertex, so each building's colour is repeated over its ring. */
  private buildingColors(p: RegionRenderPayload) {
    const c = new Uint8Array(p.bStart[p.bCount] * 4);
    for (let i = 0; i < p.bCount; i++) {
      const k = p.bKind[i];
      const col = this.toggles.kinds[k] ? KIND_COLORS[k] : ([0, 0, 0, 0] as RGBA);
      for (let v = p.bStart[i]; v < p.bStart[i + 1]; v++) c.set(col, v * 4);
    }
    return c;
  }

  refreshBuildingColors() {
    for (const g of this.regions.values()) g.colors = this.buildingColors(g.p);
    this.version++;
  }

  setSnapshot(s: SnapshotMsg) {
    this.snapshot = s;
    const cols = new Uint8Array(s.n * 4);
    const byState = this.toggles.colorBy === 'state';
    for (let i = 0; i < s.n; i++) {
      const m = s.meta[i];
      cols.set(byState ? STATE_COLORS[m >> 3] : STAGE_COLORS[m & 7], i * 4);
    }
    this.agentColors = cols;
  }

  /** Footprint coordinates of one building (for the selection outline). */
  footprint(id: number): Float64Array | null {
    for (const g of this.regions.values()) {
      const p = g.p;
      for (let i = 0; i < p.bCount; i++) if (p.bIds[i] === id) return p.bCoords.slice(p.bStart[i] * 2, p.bStart[i + 1] * 2);
    }
    return null;
  }

  layers(): Layer[] {
    const lod = lodFor(this.zoom);
    const t = this.toggles;
    const out: Layer[] = [];
    const v = this.version;

    // Inter-city network.
    if (t.interCity && this.zoom < 13.5) {
      for (const tile of this.tiles.values()) {
        out.push(
          new PathLayer({
            id: `ic-${tile.tileId}`,
            data: { length: tile.count, startIndices: tile.start.subarray(0, tile.count), attributes: { getPath: { value: tile.coords, size: 2 } } },
            _pathType: 'open',
            getColor: [255, 130, 60, 150],
            getWidth: 1.6,
            widthUnits: 'pixels',
          } as never),
        );
      }
    }

    // Buildings and streets of ACTIVE regions.
    for (const [rid, g] of this.regions) {
      const p = g.p;
      out.push(
        new SolidPolygonLayer({
          id: `bld-${rid}`,
          data: {
            length: p.bCount,
            startIndices: p.bStart.subarray(0, p.bCount),
            attributes: { getPolygon: { value: p.bCoords, size: 2 }, getFillColor: { value: g.colors, size: 4, normalized: true } },
          },
          _normalize: false,
          pickable: true,
          visible: lod.buildings,
          updateTriggers: { getFillColor: v },
        } as never),
      );
      if (lod.outlines) {
        out.push(
          new PathLayer({
            id: `bldo-${rid}`,
            data: { length: p.bCount, startIndices: p.bStart.subarray(0, p.bCount), attributes: { getPath: { value: p.bCoords, size: 2 } } },
            _pathType: 'open',
            getColor: [0, 0, 0, 120],
            getWidth: 1,
            widthUnits: 'pixels',
          } as never),
        );
      }
      if (t.roads && lod.roads) {
        out.push(
          new PathLayer({
            id: `road-${rid}`,
            data: {
              length: p.roadCount,
              startIndices: p.roadStart.subarray(0, p.roadCount),
              attributes: { getPath: { value: p.roadCoords, size: 2 }, getColor: { value: g.roadColors, size: 4, normalized: true } },
            },
            _pathType: 'open',
            getWidth: 1.5,
            widthUnits: 'pixels',
          } as never),
        );
      }
    }

    if (this.selectedBuilding) {
      out.push(
        new PathLayer({
          id: 'sel-building',
          data: [{ path: toPairs(this.selectedBuilding.coords) }],
          getPath: (d: { path: number[][] }) => d.path,
          getColor: [255, 255, 255, 255],
          getWidth: 3,
          widthUnits: 'pixels',
        } as never),
      );
    }

    // Region states and migration flows.
    const rm = this.regionMsg;
    if (rm) {
      const outlines = rm.active.map((a) => ({
        path: [[a.bbox[0], a.bbox[1]], [a.bbox[2], a.bbox[1]], [a.bbox[2], a.bbox[3]], [a.bbox[0], a.bbox[3]], [a.bbox[0], a.bbox[1]]],
        color: a.loading ? [255, 220, 60, 230] : a.pinned ? [60, 230, 255, 220] : [80, 240, 140, 200],
      }));
      out.push(
        new PathLayer({
          id: 'region-outlines',
          data: outlines,
          getPath: (d: { path: number[][] }) => d.path,
          getColor: (d: { color: RGBA }) => d.color,
          getWidth: 2,
          widthUnits: 'pixels',
          visible: lod.regionOutlines,
        } as never),
      );
      if (t.markers && lod.markers) {
        const idx = [...Array(rm.n).keys()].filter((i) => rm.pop[i] > 0 || rm.state[i] >= 2);
        out.push(
          new ScatterplotLayer({
            id: 'region-markers',
            data: idx,
            getPosition: (i: number) => [rm.lng[i], rm.lat[i]],
            getRadius: (i: number) => 120 + Math.sqrt(rm.pop[i]) * 22,
            radiusUnits: 'meters',
            radiusMinPixels: 3,
            radiusMaxPixels: 60,
            getFillColor: (i: number) => (rm.state[i] === 2 ? [70, 235, 130, 150] : rm.state[i] === 3 ? [255, 220, 60, 150] : [255, 140, 30, 160]),
            getLineColor: (i: number) => (rm.growth[i] < 0 ? [255, 80, 80, 255] : [255, 255, 255, 200]),
            stroked: true,
            lineWidthMinPixels: 1,
            pickable: true,
            updateTriggers: { getFillColor: rm, getRadius: rm, getLineColor: rm },
          }),
        );
        if (lod.markerLabels) {
          const big = idx.filter((i) => rm.pop[i] >= 1 && rm.labels[i]).sort((a, b) => rm.pop[b] - rm.pop[a]).slice(0, 60);
          out.push(
            new TextLayer({
              id: 'region-labels',
              data: big,
              getPosition: (i: number) => [rm.lng[i], rm.lat[i]],
              getText: (i: number) => `${rm.labels[i]} · ${fmt(rm.pop[i])}`,
              getSize: 12,
              getColor: [255, 255, 255, 235],
              getPixelOffset: [0, -16],
              outlineWidth: 3,
              outlineColor: [0, 0, 0, 220],
              fontSettings: { sdf: true },
              characterSet: 'auto',
              updateTriggers: { getText: rm },
            }),
          );
        }
      }
      if (t.flows && rm.flows.length) {
        const max = Math.max(...rm.flows.map((f) => f.count));
        out.push(
          new ArcLayer({
            id: 'flows',
            data: rm.flows,
            getSourcePosition: (f: { from: [number, number] }) => f.from,
            getTargetPosition: (f: { to: [number, number] }) => f.to,
            getSourceColor: [255, 150, 40, 210],
            getTargetColor: [80, 240, 150, 230],
            getWidth: (f: { count: number }) => 1 + 5 * Math.sqrt(f.count / max),
            widthUnits: 'pixels',
            getHeight: 0.35,
            updateTriggers: { getWidth: rm },
          }),
        );
      }
    }

    // Debug route.
    const r = this.route;
    const routePaths: { path: number[][]; color: RGBA }[] = [];
    if (r.walk) routePaths.push({ path: toPairs(r.walk), color: [140, 255, 120, 230] });
    if (r.drive) routePaths.push({ path: toPairs(r.drive), color: [60, 220, 255, 255] });
    if (routePaths.length)
      out.push(
        new PathLayer({
          id: 'route',
          data: routePaths,
          getPath: (d: { path: number[][] }) => d.path,
          getColor: (d: { color: RGBA }) => d.color,
          getWidth: 5,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
        } as never),
      );
    const pins = [r.a, r.b].filter(Boolean) as [number, number][];
    if (pins.length)
      out.push(
        new ScatterplotLayer({
          id: 'route-pins',
          data: pins,
          getPosition: (d: [number, number]) => d,
          getRadius: 7,
          radiusUnits: 'pixels',
          getFillColor: [255, 255, 255, 255],
          getLineColor: [0, 0, 0, 255],
          stroked: true,
          lineWidthMinPixels: 2,
        }),
      );

    // Selected person's route.
    if (this.personPath) {
      out.push(
        new PathLayer({
          id: 'person-path',
          data: [{ path: toPairs(this.personPath) }],
          getPath: (d: { path: number[][] }) => d.path,
          getColor: [255, 255, 255, 210],
          getWidth: 3,
          widthUnits: 'pixels',
          jointRounded: true,
        } as never),
      );
    }

    // Start picker: the point and the region cell that will load first.
    if (this.pick) {
      const [lng, lat] = this.pick;
      const sz = CONFIG.regionSizeDeg;
      const w = Math.floor((lng + 180) / sz) * sz - 180, s0 = Math.floor((lat + 90) / sz) * sz - 90;
      out.push(
        new PathLayer({
          id: 'pick-cell',
          data: [{ path: [[w, s0], [w + sz, s0], [w + sz, s0 + sz], [w, s0 + sz], [w, s0]] }],
          getPath: (d: { path: number[][] }) => d.path,
          getColor: [80, 225, 255, 230],
          getWidth: 2,
          widthUnits: 'pixels',
        } as never),
        new ScatterplotLayer({
          id: 'pick-point',
          data: [this.pick],
          getPosition: (d: [number, number]) => d,
          getRadius: 8,
          radiusUnits: 'pixels',
          getFillColor: [255, 196, 61, 255],
          getLineColor: [0, 0, 0, 255],
          stroked: true,
          lineWidthMinPixels: 2,
        }),
      );
    }

    // People.
    const s = this.snapshot;
    if (s && t.agents && lod.agents) {
      out.push(
        new ScatterplotLayer({
          id: 'agents',
          data: { length: s.n, attributes: { getPosition: { value: s.pos, size: 2 }, getFillColor: { value: this.agentColors, size: 4, normalized: true } } },
          getRadius: lod.agentRadius,
          radiusUnits: 'pixels',
          stroked: true,
          getLineColor: [0, 0, 0, 200],
          lineWidthMinPixels: 0.8,
          pickable: true,
        } as never),
      );
    }
    if (this.personPos) {
      out.push(
        new ScatterplotLayer({
          id: 'person-ring',
          data: [this.personPos],
          getPosition: (d: [number, number]) => d,
          getRadius: 11,
          radiusUnits: 'pixels',
          filled: false,
          stroked: true,
          getLineColor: [255, 255, 255, 255],
          lineWidthMinPixels: 2.5,
        }),
      );
    }
    return out;
  }
}

function toPairs(a: Float64Array): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < a.length; i += 2) out.push([a[i], a[i + 1]]);
  return out;
}

export function fmt(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e4) return Math.round(n / 1000) + 'k';
  if (n >= 1e3) return (n / 1000).toFixed(1) + 'k';
  return String(Math.round(n));
}
