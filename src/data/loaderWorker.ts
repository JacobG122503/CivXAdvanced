/**
 * The loader worker: fetches OSM per region / super-tile (IndexedDB cache first, then Overpass),
 * parses it into typed arrays and hands them back.
 * One download at a time; region requests jump ahead of inter-city tiles.
 */
import { CONFIG } from '../config';
import type { BBox } from '../shared/types';
import { footprintKey, idbClear, idbGet, idbPut, OSM_STORE, regionKey, tileKey } from './cache';
import { overtureRegion, type AddressPoint, type ExtraBuilding } from './overture';
import { regionQuery, runOverpass, tileQuery } from './overpass';
import { buffersOf, parseRegion, parseTile, type OsmElement } from './parse';

type Kind = 'region' | 'tile';
interface Job {
  kind: Kind;
  id: number;
  bbox: BBox;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const queue: Job[] = [];
let busy = false;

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
  } else if (m.type === 'clearCache') {
    idbClear(OSM_STORE).then(() => ctx.postMessage({ type: 'cacheCleared' }));
  }
};

/** Loading stages, for the progress screen: osm (Overpass), buildings (Overture tiles), parse. */
export type Stage = 'cache' | 'osm' | 'buildings' | 'parse';
let stage: Stage = 'osm';

function status(job: Job, text: string, done?: number, total?: number) {
  ctx.postMessage({ type: 'status', kind: job.kind, id: job.id, text, stage, done, total, queued: queue.length });
}

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    const elements = await fetchElements(job);
    if (job.kind === 'region') {
      const extra = await fetchFootprints(job);
      stage = 'parse';
      status(job, 'building the map');
      const parsed = parseRegion(elements, job.id, job.bbox, extra.buildings, extra.addresses);
      ctx.postMessage({ type: 'loaded', kind: job.kind, id: job.id, sim: parsed.sim, render: parsed.render }, buffersOf(parsed));
    } else {
      stage = 'parse';
      status(job, 'building the map');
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
    stage = 'cache';
    status(job, 'from cache');
    return JSON.parse(cached).elements;
  }
  stage = 'osm';
  const q = job.kind === 'region' ? regionQuery(job.bbox) : tileQuery(job.bbox);
  const text = await runOverpass(q, CONFIG.overpassEndpoints, (s) => status(job, s));
  await idbPut(OSM_STORE, key, text);
  return JSON.parse(text).elements;
}

/** Footprints of every building OSM lacks, and official address points (Overture), cached per region. */
async function fetchFootprints(job: Job): Promise<{ buildings: ExtraBuilding[]; addresses: AddressPoint[] }> {
  const key = footprintKey(job.id);
  const cached = await idbGet<{ buildings: ExtraBuilding[]; addresses?: AddressPoint[] }>(OSM_STORE, key);
  if (cached?.addresses) return { buildings: cached.buildings, addresses: cached.addresses };
  stage = 'buildings';
  status(job, 'buildings', 0, 1);
  const r = await overtureRegion(job.bbox, (done, total) => status(job, `buildings ${done}/${total}`, done, total));
  await idbPut(OSM_STORE, key, r);
  return r;
}
