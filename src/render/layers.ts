/**
 * Every deck.gl layer, built from typed arrays (never from per-frame JS object reads).
 * Region detail (footprints, roads) is held per region and dropped when the region is demoted.
 */
import { ArcLayer, IconLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type { RegionsMsg, SnapshotMsg } from '../shared/messages';
import type { RegionRenderPayload, TileRenderPayload } from '../shared/types';
import { lodFor } from './lod';
import { CONFIG } from '../config';
import { vehicleAtlas } from './vehicles';
import { airportList, PORTS } from '../sim/travel';

/** Airports and ports on the map: big airports from far out, all of them closer in. */
const BIG_AIRPORTS = airportList.filter((a) => a[4]);
const PORT_PTS = PORTS.map((p) => ({ name: p[0], pos: [p[1], p[2]] as [number, number] }));

type TripGroup = { n: number; idx: Uint32Array; pos: Float64Array; angle: Float32Array };
const emptyTrips = (): TripGroup => ({ n: 0, idx: new Uint32Array(0), pos: new Float64Array(0), angle: new Float32Array(0) });
/** Trip layers by how they travel (travel HOW: 0 road, 1 air, 3 sea, 4 rail). */
const TRIP_LAYERS: { how: number; id: string; icon: string; size: number; color?: [number, number, number, number]; maxZoom?: number }[] = [
  { how: 0, id: 'trip-cars', icon: 'car', size: 13, color: [255, 120, 90, 235], maxZoom: 12.5 },
  { how: 4, id: 'trains', icon: 'train', size: 22 },
  { how: 3, id: 'ships', icon: 'ship', size: 24 },
  { how: 1, id: 'planes', icon: 'plane', size: 26 },
];

type RGBA = [number, number, number, number];

export const KIND_COLORS: RGBA[] = [
  [150, 150, 150, 55], // other
  [255, 196, 61, 150], // home
  [64, 156, 255, 170], // work
  [205, 95, 255, 185], // school
  [60, 225, 120, 170], // leisure
  [150, 205, 60, 75], // park: olive, apart from leisure's green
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
  outlines: boolean;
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
  /** A world built from scratch: per-vertex heights, street widths (m) and field colours. */
  heights?: Float32Array;
  roadWidths?: Float32Array;
  groundColors?: Uint8Array;
}

/** Street widths in metres by class (scratch worlds draw them to scale). */
const ROAD_WIDTH = (cls: number) => (cls <= 7 ? 10 : cls <= 9 ? 12 : 8);

export class RenderState {
  regions = new Map<number, RegionGfx>();
  tiles = new Map<number, TileRenderPayload>();
  snapshot: SnapshotMsg | null = null;
  /** People on foot (or at a place) and people driving, as indices into the snapshot. */
  walk = { n: 0, idx: new Uint32Array(0), pos: new Float64Array(0), colors: new Uint8Array(0) };
  cars = { n: 0, idx: new Uint32Array(0), pos: new Float64Array(0), colors: new Uint8Array(0), angle: new Float32Array(0) };
  /** Households travelling off the map, by how they travel, as indices into the snapshot's trips. */
  trips = new Map<number, TripGroup>();
  regionMsg: RegionsMsg | null = null;
  personPath: Float64Array | null = null;
  personPos: [number, number] | null = null;
  selectedBuilding: { coords: Float64Array } | null = null;
  toggles: Toggles = {
    kinds: [true, true, true, true, true, true],
    outlines: false,
    roads: true,
    interCity: true,
    flows: true,
    markers: true,
    agents: true,
    colorBy: 'stage',
  };
  zoom = 15;
  /** The chosen start point while picking where a world begins. */
  pick: [number, number] | null = null;
  /** A world built from scratch: buildings in 3D and true colours, streets to scale. */
  scratch = false;
  private version = 0;

  addRegion(p: RegionRenderPayload) {
    const roadColors = new Uint8Array((p.roadCoords.length / 2) * 4);
    for (let w = 0; w < p.roadCount; w++) {
      const c = p.roadColor ? (Array.from(p.roadColor.subarray(w * 4, w * 4 + 4)) as RGBA) : ROAD_COLOR(p.roadClass[w]);
      for (let v = p.roadStart[w]; v < p.roadStart[w + 1]; v++) roadColors.set(c, v * 4);
    }
    const g: RegionGfx = { p, colors: this.buildingColors(p), roadColors };
    if (p.bHeight) {
      g.heights = new Float32Array(p.bStart[p.bCount]);
      for (let i = 0; i < p.bCount; i++) g.heights.fill(p.bHeight[i], p.bStart[i], p.bStart[i + 1]);
      g.roadWidths = new Float32Array(p.roadCoords.length / 2);
      for (let w = 0; w < p.roadCount; w++) g.roadWidths.fill(ROAD_WIDTH(p.roadClass[w]), p.roadStart[w], p.roadStart[w + 1]);
      const gn = p.gCount ?? 0;
      g.groundColors = new Uint8Array((gn ? p.gStart![gn] : 0) * 4);
      for (let i = 0; i < gn; i++) for (let v = p.gStart![i]; v < p.gStart![i + 1]; v++) g.groundColors.set(p.gColor!.subarray(i * 4, i * 4 + 4), v * 4);
    }
    this.regions.set(p.regionId, g);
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
      const own = p.bColor ? (Array.from(p.bColor.subarray(i * 4, i * 4 + 4)) as RGBA) : KIND_COLORS[k];
      const col = this.toggles.kinds[k] ? own : ([0, 0, 0, 0] as RGBA);
      for (let v = p.bStart[i]; v < p.bStart[i + 1]; v++) c.set(col, v * 4);
    }
    return c;
  }

  /** A building's type changed (255 = removed). */
  setBuildingKind(id: number, kind: number) {
    for (const g of this.regions.values()) {
      const i = g.p.bIds.indexOf(id);
      if (i < 0) continue;
      g.p.bKind[i] = kind;
      g.colors = this.buildingColors(g.p);
      this.version++;
      return;
    }
  }

  refreshBuildingColors() {
    for (const g of this.regions.values()) g.colors = this.buildingColors(g.p);
    this.version++;
  }

  setSnapshot(s: SnapshotMsg) {
    this.snapshot = s;
    const byState = this.toggles.colorBy === 'state';
    let nc = 0;
    for (let i = 0; i < s.n; i++) if (s.meta[i] & 64) nc++;
    const W = { n: s.n - nc, idx: new Uint32Array(s.n - nc), pos: new Float64Array((s.n - nc) * 2), colors: new Uint8Array((s.n - nc) * 4) };
    const C = { n: nc, idx: new Uint32Array(nc), pos: new Float64Array(nc * 2), colors: new Uint8Array(nc * 4), angle: new Float32Array(nc) };
    let w = 0, c = 0;
    for (let i = 0; i < s.n; i++) {
      const m = s.meta[i];
      const col = byState ? STATE_COLORS[(m >> 3) & 7] : STAGE_COLORS[m & 7];
      if (m & 64) {
        C.idx[c] = i;
        C.pos[c * 2] = s.pos[i * 2];
        C.pos[c * 2 + 1] = s.pos[i * 2 + 1];
        C.colors.set(col, c * 4);
        // deck.gl turns icons counter-clockwise; headings run clockwise from north.
        C.angle[c] = -(s.heading[i] / 256) * 360;
        c++;
      } else {
        W.idx[w] = i;
        W.pos[w * 2] = s.pos[i * 2];
        W.pos[w * 2 + 1] = s.pos[i * 2 + 1];
        W.colors.set(col, w * 4);
        w++;
      }
    }
    this.walk = W;
    this.cars = C;
    const count = new Map<number, number>();
    for (let j = 0; j < s.tripN; j++) {
      const h = s.trips[j * 4 + 3];
      count.set(h, (count.get(h) ?? 0) + 1);
    }
    const groups = new Map<number, TripGroup>();
    for (const [h, n] of count) groups.set(h, { n: 0, idx: new Uint32Array(n), pos: new Float64Array(n * 2), angle: new Float32Array(n) });
    for (let j = 0; j < s.tripN; j++) {
      const o = groups.get(s.trips[j * 4 + 3])!;
      const k = o.n++;
      o.idx[k] = j;
      o.pos[k * 2] = s.trips[j * 4];
      o.pos[k * 2 + 1] = s.trips[j * 4 + 1];
      o.angle[k] = -s.trips[j * 4 + 2];
    }
    this.trips = groups;
  }

  /** The snapshot person behind a picked object, if any. */
  pickedPerson(layerId: string, index: number): number | null {
    const s = this.snapshot;
    if (!s || index < 0) return null;
    if (layerId === 'agents') return index < this.walk.n ? s.ids[this.walk.idx[index]] : null;
    if (layerId === 'cars') return index < this.cars.n ? s.ids[this.cars.idx[index]] : null;
    const tl = TRIP_LAYERS.find((l) => l.id === layerId);
    if (tl) {
      const o = this.trips.get(tl.how) ?? emptyTrips();
      return index < o.n ? s.tripIds[o.idx[index]] : null;
    }
    return null;
  }

  /** Where a travelling household's first member is, if they're on their way off the map. */
  tripPos(id: number): [number, number] | null {
    const s = this.snapshot;
    if (!s) return null;
    for (let j = 0; j < s.tripN; j++) if (s.tripIds[j] === id) return [s.trips[j * 4], s.trips[j * 4 + 1]];
    return null;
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

    // Inter-city network (a world built from scratch: every street, until the towns' own take over).
    if (t.interCity && this.zoom < (this.scratch ? 12.5 : 13.5)) {
      for (const tile of this.tiles.values()) {
        out.push(
          new PathLayer({
            id: `ic-${tile.tileId}`,
            data: { length: tile.count, startIndices: tile.start.subarray(0, tile.count), attributes: { getPath: { value: tile.coords, size: 2 } } },
            _pathType: 'open',
            getColor: this.scratch ? [70, 66, 60, 200] : [255, 130, 60, 150],
            getWidth: this.scratch ? 1.2 : 1.6,
            widthUnits: 'pixels',
          } as never),
        );
      }
    }

    // Fields, under everything else.
    for (const [rid, g] of this.regions) {
      const p = g.p;
      if (!g.groundColors || !p.gCount || !lod.buildings) continue;
      out.push(
        new SolidPolygonLayer({
          id: `gnd-${rid}`,
          data: {
            length: p.gCount,
            startIndices: p.gStart!.subarray(0, p.gCount),
            attributes: { getPolygon: { value: p.gCoords, size: 2 }, getFillColor: { value: g.groundColors, size: 4, normalized: true } },
          },
          _normalize: false,
          updateTriggers: { getFillColor: v },
        } as never),
      );
    }
    // Streets drawn to scale, under the buildings.
    for (const [rid, g] of this.regions) {
      const p = g.p;
      if (!g.roadWidths || !t.roads || !lod.roads) continue;
      out.push(
        new PathLayer({
          id: `road-${rid}`,
          data: {
            length: p.roadCount,
            startIndices: p.roadStart.subarray(0, p.roadCount),
            attributes: {
              getPath: { value: p.roadCoords, size: 2 },
              getColor: { value: g.roadColors, size: 4, normalized: true },
              getWidth: { value: g.roadWidths, size: 1 },
            },
          },
          _pathType: 'open',
          widthUnits: 'meters',
          widthMinPixels: 1.5,
          jointRounded: true,
          capRounded: true,
        } as never),
      );
    }

    // Buildings and streets of ACTIVE regions.
    for (const [rid, g] of this.regions) {
      const p = g.p;
      if (g.heights) {
        out.push(
          new SolidPolygonLayer({
            id: `bld-${rid}`,
            data: {
              length: p.bCount,
              startIndices: p.bStart.subarray(0, p.bCount),
              attributes: {
                getPolygon: { value: p.bCoords, size: 2 },
                getFillColor: { value: g.colors, size: 4, normalized: true },
                getElevation: { value: g.heights, size: 1 },
              },
            },
            _normalize: false,
            extruded: true,
            material: { ambient: 0.55, diffuse: 0.55, shininess: 12, specularColor: [40, 40, 40] },
            pickable: true,
            visible: lod.buildings,
            updateTriggers: { getFillColor: v },
          } as never),
        );
        continue;
      }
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
      if (t.outlines && lod.outlines) {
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
      if (t.markers && lod.markers) {
        // One circle per town where people live: size grows with population (log scale, so a
        // village and a capital both read), click for the town.
        const tw = rm.towns;
        const idx = [...Array(tw.n).keys()].sort((a, b) => tw.pop[b] - tw.pop[a]);
        const radius = (i: number) => 4 + 6 * Math.log10(tw.pop[i] + 1);
        out.push(
          new ScatterplotLayer({
            id: 'region-markers',
            data: idx,
            getPosition: (i: number) => [tw.lng[i], tw.lat[i]],
            getRadius: radius,
            radiusUnits: 'pixels',
            getFillColor: [255, 170, 50, 150],
            getLineColor: [255, 255, 255, 210],
            stroked: true,
            lineWidthUnits: 'pixels',
            getLineWidth: 1,
            pickable: true,
            updateTriggers: { getRadius: rm },
          }),
        );
        if (lod.markerLabels) {
          // Biggest first; a label that would sit on one already placed is left out (zoom in for it).
          const px = 360 / (512 * Math.pow(2, this.zoom));
          const boxes: number[][] = [];
          const big: number[] = [];
          for (const i of idx) {
            if (big.length >= 120) break;
            const k = Math.cos((tw.lat[i] * Math.PI) / 180);
            const w = (tw.names[i].length + 7) * 7.2 * px, h = 15 * px * k;
            const cy = tw.lat[i] + (radius(i) + 9) * px * k;
            const b = [tw.lng[i] - w / 2, cy - h / 2, tw.lng[i] + w / 2, cy + h / 2];
            if (boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
            boxes.push(b);
            big.push(i);
          }
          out.push(
            new TextLayer({
              id: 'region-labels',
              data: big,
              getPosition: (i: number) => [tw.lng[i], tw.lat[i]],
              getText: (i: number) => `${tw.names[i]} · ${fmt(tw.pop[i])}`,
              getSize: 12,
              getColor: [255, 255, 255, 235],
              getPixelOffset: (i: number) => [0, -radius(i) - 9],
              outlineWidth: 3,
              outlineColor: [0, 0, 0, 220],
              fontSettings: { sdf: true },
              characterSet: 'auto',
              updateTriggers: { getText: rm, getPixelOffset: rm },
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
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
        }),
      );
    }

    // People: on foot, and in their cars.
    const s = this.snapshot;
    if (s && t.agents && lod.agents) {
      const W = this.walk, C = this.cars;
      out.push(
        new ScatterplotLayer({
          id: 'agents',
          data: { length: W.n, attributes: { getPosition: { value: W.pos, size: 2 }, getFillColor: { value: W.colors, size: 4, normalized: true } } },
          getRadius: lod.agentRadius,
          radiusUnits: 'pixels',
          stroked: true,
          getLineColor: [0, 0, 0, 200],
          lineWidthUnits: 'pixels',
          getLineWidth: 0.8,
          pickable: true,
        } as never),
      );
      if (C.n) {
        const v = vehicleAtlas();
        const common = {
          data: {
            length: C.n,
            attributes: {
              getPosition: { value: C.pos, size: 2 },
              getColor: { value: C.colors, size: 4, normalized: true },
              getAngle: { value: C.angle, size: 1 },
            },
          },
          iconAtlas: v.atlas,
          iconMapping: v.mapping,
          getSize: 6.4,
          sizeUnits: 'meters',
          sizeMinPixels: lod.agentRadius * 3.6,
          sizeMaxPixels: 110,
          billboard: false,
        };
        out.push(new IconLayer({ ...common, id: 'cars-outline', getIcon: () => 'carOutline' } as never));
        out.push(
          new IconLayer({
            id: 'cars',
            ...common,
            // A real car's length, but never smaller than a dot on screen.
            getIcon: () => 'car',
            pickable: true,
          } as never),
        );
      }
    }
    // Airports and ports: the big ones from far out, every airport closer in, codes when near (a world
    // built from scratch has none).
    if (!this.scratch && this.zoom >= 3.5 && this.zoom < 13) {
      const v = vehicleAtlas();
      const airports = this.zoom >= 6.5 ? airportList : BIG_AIRPORTS;
      const sz = this.zoom >= 8 ? 15 : 11;
      out.push(
        new IconLayer({
          id: 'airports',
          data: airports,
          iconAtlas: v.atlas,
          iconMapping: v.mapping,
          getIcon: () => 'plane',
          getPosition: (a: (typeof airportList)[number]) => [a[2], a[3]],
          getAngle: -45,
          getSize: sz,
          sizeUnits: 'pixels',
          billboard: false,
          opacity: 0.75,
        } as never),
        new IconLayer({
          id: 'ports',
          data: PORT_PTS,
          iconAtlas: v.atlas,
          iconMapping: v.mapping,
          getIcon: () => 'ship',
          getPosition: (p: { pos: [number, number] }) => p.pos,
          getSize: sz + 1,
          sizeUnits: 'pixels',
          billboard: false,
          opacity: 0.75,
        } as never),
      );
      if (this.zoom >= 7) {
        out.push(
          new TextLayer({
            id: 'airport-codes',
            data: this.zoom >= 9 ? airports : BIG_AIRPORTS,
            getPosition: (a: (typeof airportList)[number]) => [a[2], a[3]],
            getText: (a: (typeof airportList)[number]) => (this.zoom >= 10 ? `${a[1]} (${a[0]})` : a[0]),
            getSize: 11,
            getColor: [200, 225, 255, 220],
            getPixelOffset: [0, 14],
            fontFamily: 'system-ui, sans-serif',
            outlineWidth: 2,
            outlineColor: [6, 9, 16, 230],
            fontSettings: { sdf: true },
          } as never),
          new TextLayer({
            id: 'port-names',
            data: PORT_PTS,
            getPosition: (p: { pos: [number, number] }) => p.pos,
            getText: (p: { name: string }) => `Port of ${p.name}`,
            getSize: 11,
            getColor: [170, 220, 235, 220],
            getPixelOffset: [0, 15],
            fontFamily: 'system-ui, sans-serif',
            outlineWidth: 2,
            outlineColor: [6, 9, 16, 230],
            fontSettings: { sdf: true },
          } as never),
        );
      }
    }
    // Households moving between towns off the map: by car, train, ship and plane.
    if (s && t.agents) {
      const v = vehicleAtlas();
      for (const l of TRIP_LAYERS) {
        const o = this.trips.get(l.how);
        if (!o?.n || (l.maxZoom && this.zoom >= l.maxZoom)) continue;
        out.push(
          new IconLayer({
            id: l.id,
            data: { length: o.n, attributes: { getPosition: { value: o.pos, size: 2 }, getAngle: { value: o.angle, size: 1 } } },
            iconAtlas: v.atlas,
            iconMapping: v.mapping,
            getIcon: () => l.icon,
            ...(l.color ? { getColor: l.color } : {}),
            getSize: l.size,
            sizeUnits: 'pixels',
            billboard: false,
            pickable: true,
          } as never),
        );
      }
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
          lineWidthUnits: 'pixels',
          getLineWidth: 2.5,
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
