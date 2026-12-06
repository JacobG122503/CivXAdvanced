/**
 * The loader worker: fetches each region (IndexedDB cache first, then Overture's map tiles from a
 * CDN, about a second; the public Overpass servers only if that fails) and the major roads per
 * super-tile (Overpass), parses them into typed arrays and hands them back.
 *
 * Two lanes:
 *  - the main lane serves what the sim needs now, several jobs at a time, regions before tiles;
 *  - the prefetch lane quietly downloads regions the camera is likely to reach next (every town
 *    where people live, neighbours) into the cache, so opening them later is instant.
 * A main job for a region the prefetch lane is already fetching waits for that download.
 */
import { CONFIG } from '../config';
import type { BBox } from '../shared/types';
import { footprintKey, idbClear, idbGet, idbHas, idbPut, mapKey, OSM_STORE, regionKey, tileKey } from './cache';
import { overtureRegion, type AddressPoint, type ExtraBuilding } from './overture';
import { overtureMap, type OvertureMap } from './overtureMap';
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
/**
 * Main-lane jobs running now, and how many may run at once: spread over the public servers (each
 * takes a request or two at a time from one user), so a zoomed-out view of many towns fills fast.
 * Road tiles have a lane of their own, so they never wait behind towns.
 */
let running = 0;
const LANES = 6;
let tileRunning = false;
let prefetchQueue: Job[] = [];
/** Background downloads running, and the pump looking for the next (it awaits the cache). */
let prefetchRunning = 0;
let pumping = false;
/** Prefetch downloads in progress, by region id. */
const inflight = new Map<number, Promise<unknown>>();
/** The user's building-type corrections, applied to every parse. */
let edits = new Map<number, number>();

ctx.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'load') {
    if (queue.some((j) => j.kind === m.kind && j.id === m.id)) return;
    const job: Job = { kind: m.kind, id: m.id, bbox: m.bbox };
    queue.push(job);
    pump();
  } else if (m.type === 'cancel') {
    const i = queue.findIndex((j) => j.kind === m.kind && j.id === m.id);
    if (i >= 0) queue.splice(i, 1);
  } else if (m.type === 'prefetch') {
    // The newest list replaces the old one (nearest first).
    prefetchQueue = (m.regions as { id: number; bbox: BBox }[]).map((r) => ({ kind: 'region' as const, id: r.id, bbox: r.bbox }));
    pumpPrefetch();
  } else if (m.type === 'edits') {
    edits = new Map(Object.entries(m.edits as Record<string, number>).map(([k, v]) => [Number(k), v]));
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

function pump() {
  if (!tileRunning) {
    const i = queue.findIndex((j) => j.kind === 'tile');
    if (i >= 0) {
      tileRunning = true;
      void run(queue.splice(i, 1)[0]);
    }
  }
  while (running < LANES) {
    const i = queue.findIndex((j) => j.kind === 'region');
    if (i < 0) break;
    running++;
    void run(queue.splice(i, 1)[0]);
  }
}

async function run(job: Job) {
  try {
    if (job.kind === 'region') {
      const m = await fetchMap(job);
      stage = 'parse';
      status(job, 'building the map');
      const parsed = parseRegion(m.elements, job.id, job.bbox, m.buildings, m.addresses, edits);
      ctx.postMessage({ type: 'loaded', kind: job.kind, id: job.id, sim: parsed.sim, render: parsed.render }, buffersOf(parsed));
    } else {
      const elements = await fetchElements(job);
      stage = 'parse';
      status(job, 'building the map');
      const parsed = parseTile(elements, job.id, job.bbox);
      ctx.postMessage({ type: 'loaded', kind: job.kind, id: job.id, sim: parsed.sim, render: parsed.render }, buffersOf(parsed));
    }
  } catch (err) {
    ctx.postMessage({ type: 'failed', kind: job.kind, id: job.id, reason: (err as Error).message });
  } finally {
    if (job.kind === 'tile') tileRunning = false;
    else running--;
    ctx.postMessage({ type: 'status', kind: job.kind, id: job.id, text: 'done', queued: queue.length });
    pump();
    void pumpPrefetch();
  }
}

/**
 * Background downloads into the cache, a few side by side while nothing is wanted right now (one
 * while something is), so that wherever you go next is usually on disk already.
 */
async function pumpPrefetch() {
  if (pumping) return;
  pumping = true;
  try {
    while (prefetchRunning < (running === 0 ? 4 : 1)) {
      let job: Job | undefined;
      // Skip what's cached already or being loaded for real.
      while ((job = prefetchQueue.shift())) {
        if (inflight.has(job.id) || queue.some((j) => j.kind === 'region' && j.id === job!.id)) continue;
        if (await cachedMap(job.id)) continue;
        break;
      }
      if (!job) return;
      prefetchRunning++;
      void prefetchOne(job).finally(() => {
        prefetchRunning--;
        setTimeout(pumpPrefetch, 300);
      });
    }
  } finally {
    pumping = false;
  }
}

async function prefetchOne(j: Job) {
  const work = (async () => {
    await idbPut(OSM_STORE, mapKey(j.id), await overtureMap(j.bbox, () => {}));
  })();
  inflight.set(j.id, work);
  try {
    await work;
    ctx.postMessage({ type: 'prefetched', id: j.id });
  } catch {
    /* it'll be fetched for real if it's ever needed */
  } finally {
    inflight.delete(j.id);
  }
}

async function hasFootprints(id: number) {
  const f = await idbGet<{ addresses?: unknown }>(OSM_STORE, footprintKey(id));
  return !!f?.addresses;
}

/** On disk already: from Overture's tiles, or from Overpass and Overture's footprints (older). */
async function cachedMap(id: number) {
  return (await idbHas(OSM_STORE, mapKey(id))) || ((await idbHas(OSM_STORE, regionKey(id))) && (await hasFootprints(id)));
}

/**
 * Everything one region needs: from the cache (as it was first downloaded, so a town never changes
 * under its people), else Overture's tiles, else Overpass plus Overture's footprints.
 */
async function fetchMap(job: Job): Promise<OvertureMap> {
  const pending = inflight.get(job.id);
  if (pending) {
    stage = 'osm';
    status(job, 'downloading');
    await pending.catch(() => {});
  }
  const cached = await idbGet<OvertureMap>(OSM_STORE, mapKey(job.id));
  if (cached) {
    stage = 'cache';
    status(job, 'from cache');
    return cached;
  }
  if ((await idbHas(OSM_STORE, regionKey(job.id))) && (await hasFootprints(job.id))) return fromOverpass(job);
  try {
    stage = 'osm';
    status(job, 'downloading');
    const m = await overtureMap(job.bbox, (done, total) => status(job, `downloading ${done}/${total}`, done, total));
    await idbPut(OSM_STORE, mapKey(job.id), m);
    return m;
  } catch {
    return fromOverpass(job);
  }
}

async function fromOverpass(job: Job): Promise<OvertureMap> {
  // Overture runs alongside the Overpass download; its progress shows once the streets are in.
  let streetsDone = false;
  const extraP = fetchFootprints(job, () => streetsDone);
  extraP.catch(() => {});
  const elements = await fetchElements(job);
  streetsDone = true;
  const extra = await extraP;
  return { elements, buildings: extra.buildings, addresses: extra.addresses };
}

async function fetchElements(job: Job): Promise<OsmElement[]> {
  const key = job.kind === 'region' ? regionKey(job.id) : tileKey(job.id);
  const pending = job.kind === 'region' ? inflight.get(job.id) : undefined;
  if (pending) {
    stage = 'osm';
    status(job, 'downloading');
    await pending.catch(() => {});
  }
  const cached = await idbGet<string>(OSM_STORE, key);
  if (cached) {
    stage = 'cache';
    status(job, 'from cache');
    return JSON.parse(cached).elements;
  }
  stage = 'osm';
  const q = job.kind === 'region' ? regionQuery(job.bbox) : tileQuery(job.bbox);
  // A slow server gets company sooner when only a download or two is running (a busy one would
  // only crowd the servers).
  const text = await runOverpass(q, CONFIG.overpassEndpoints, (s) => status(job, s), 3, running > 2 ? 20000 : 4000);
  await idbPut(OSM_STORE, key, text);
  return JSON.parse(text).elements;
}

/** Footprints of every building OSM lacks, and official address points (Overture), cached per region. */
async function fetchFootprints(job: Job, show: () => boolean): Promise<{ buildings: ExtraBuilding[]; addresses: AddressPoint[] }> {
  const key = footprintKey(job.id);
  const pending = inflight.get(job.id);
  if (pending) await pending.catch(() => {});
  const cached = await idbGet<{ buildings: ExtraBuilding[]; addresses?: AddressPoint[] }>(OSM_STORE, key);
  if (cached?.addresses) return { buildings: cached.buildings, addresses: cached.addresses };
  const r = await overtureRegion(job.bbox, (done, total) => {
    if (!show()) return;
    stage = 'buildings';
    status(job, `buildings ${done}/${total}`, done, total);
  });
  await idbPut(OSM_STORE, key, r);
  return r;
}
