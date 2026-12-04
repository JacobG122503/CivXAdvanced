/**
 * The loader worker: fetches OSM per region / super-tile (IndexedDB cache first, then an imported
 * offline extract, then Overpass), parses it into typed arrays and hands them back.
 * One download at a time; region requests jump ahead of inter-city tiles.
 */
import { CONFIG } from '../config';
import type { BBox } from '../shared/types';
import { idbClear, idbGet, idbPut, OSM_STORE, regionKey, tileKey } from './cache';
import { regionQuery, runOverpass, tileQuery } from './overpass';
import { buffersOf, parseRegion, parseTile, type OsmElement, type OsmNode, type OsmWay } from './parse';

type Kind = 'region' | 'tile';
interface Job {
  kind: Kind;
  id: number;
  bbox: BBox;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const queue: Job[] = [];
let busy = false;
let extract: { elements: OsmElement[]; nodes: Map<number, OsmNode>; bounds: BBox } | null = null;

ctx.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'load') {
    if (queue.some((j) => j.kind === m.kind && j.id === m.id)) return;
    const job: Job = { kind: m.kind, id: m.id, bbox: m.bbox };
    if (job.kind === 'region') {
      const firstTile = queue.findIndex((j) => j.kind === 'tile');
      if (firstTile >= 0) queue.splice(firstTile, 0, job);
      else queue.push(job);
    } else queue.push(job);
    pump();
  } else if (m.type === 'cancel') {
    const i = queue.findIndex((j) => j.kind === m.kind && j.id === m.id);
    if (i >= 0) queue.splice(i, 1);
  } else if (m.type === 'extract') {
    const nodes = new Map<number, OsmNode>();
    for (const el of m.elements as OsmElement[]) if (el.type === 'node') nodes.set(el.id, el as OsmNode);
    extract = { elements: m.elements, nodes, bounds: m.bounds };
    ctx.postMessage({ type: 'extractReady', count: m.elements.length, bounds: m.bounds });
  } else if (m.type === 'clearCache') {
    idbClear(OSM_STORE).then(() => ctx.postMessage({ type: 'cacheCleared' }));
  }
};

function status(job: Job, text: string) {
  ctx.postMessage({ type: 'status', kind: job.kind, id: job.id, text, queued: queue.length });
}

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    const elements = await fetchElements(job);
    status(job, 'parsing');
    if (job.kind === 'region') {
      const parsed = parseRegion(elements, job.id, job.bbox);
      ctx.postMessage({ type: 'loaded', kind: job.kind, id: job.id, sim: parsed.sim, render: parsed.render }, buffersOf(parsed));
    } else {
      const parsed = parseTile(elements, job.id, job.bbox);
      ctx.postMessage({ type: 'loaded', kind: job.kind, id: job.id, sim: parsed.sim, render: parsed.render }, buffersOf(parsed));
    }
  } catch (err) {
    ctx.postMessage({ type: 'failed', kind: job.kind, id: job.id, reason: (err as Error).message });
  } finally {
    busy = false;
    ctx.postMessage({ type: 'status', kind: job.kind, id: job.id, text: 'done', queued: queue.length });
    pump();
  }
}

async function fetchElements(job: Job): Promise<OsmElement[]> {
  const key = job.kind === 'region' ? regionKey(job.id) : tileKey(job.id);
  const cached = await idbGet<string>(OSM_STORE, key);
  if (cached) {
    status(job, 'from cache');
    return JSON.parse(cached).elements;
  }
  if (extract && covers(extract.bounds, job.bbox)) {
    status(job, 'from imported extract');
    return fromExtract(job);
  }
  const q = job.kind === 'region' ? regionQuery(job.bbox) : tileQuery(job.bbox);
  const text = await runOverpass(q, CONFIG.overpassEndpoints, (s) => status(job, s));
  await idbPut(OSM_STORE, key, text);
  return JSON.parse(text).elements;
}

function covers(outer: BBox, inner: BBox) {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

/** Cut a region or tile out of an imported extract: ways touching the bbox, their nodes, POIs inside. */
function fromExtract(job: Job): OsmElement[] {
  const ex = extract!;
  const b = job.bbox;
  const inside = (n: OsmNode | undefined) => !!n && n.lon >= b[0] && n.lon <= b[2] && n.lat >= b[1] && n.lat <= b[3];
  const out: OsmElement[] = [];
  const need = new Set<number>();
  const major = /^(motorway|trunk|primary)(_link)?$/;
  for (const el of ex.elements) {
    if (el.type === 'way') {
      const w = el as OsmWay;
      const t = w.tags ?? {};
      if (job.kind === 'tile' && !(t.highway && major.test(t.highway))) continue;
      if (job.kind === 'region' && !(t.building || t.highway || t.landuse || t.amenity || t.leisure)) continue;
      if (!w.nodes.some((id) => inside(ex.nodes.get(id)))) continue;
      out.push(w);
      for (const id of w.nodes) need.add(id);
    } else if (el.type === 'node') {
      const n = el as OsmNode;
      const t = n.tags;
      if (t && inside(n) && (job.kind === 'tile' ? t.place : t.shop || t.amenity || t.office || t.tourism || t.leisure || t.craft)) out.push(n);
    }
  }
  for (const id of need) {
    const n = ex.nodes.get(id);
    if (n) out.push(n);
  }
  return out;
}
