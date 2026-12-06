/**
 * The loader worker: fetches OSM per region / super-tile (IndexedDB cache first, then Overpass) and
 * Overture buildings/addresses per region, parses them into typed arrays and hands them back.
 *
 * Two lanes:
 *  - the main lane serves what the sim needs now, two jobs at a time (a town and the wider road
 *    network download side by side), regions before tiles;
 *  - the prefetch lane quietly downloads regions the camera is likely to reach next (neighbours,
 *    nearby towns) into the cache, so opening them later takes a second, not a download.
 * A main job for a region the prefetch lane is already fetching waits for that download.
 */
import { CONFIG } from '../config';
import type { BBox } from '../shared/types';
import { footprintKey, idbClear, idbGet, idbHas, idbPut, OSM_STORE, regionKey, tileKey } from './cache';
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
/**
 * Main-lane jobs running now, and how many may run at once: spread over the public servers (each
 * takes a request or two at a time from one user), so a zoomed-out view of many towns fills fast.
 * Road tiles have a lane of their own, so they never wait behind towns.
 */
let running = 0;
const LANES = 6;
let tileRunning = false;
let prefetchQueue: Job[] = [];
let prefetching = false;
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
      // Overture runs alongside the Overpass download; its progress shows once the streets are in.
      let streetsDone = false;
      const extraP = fetchFootprints(job, () => streetsDone);
      extraP.catch(() => {});
      const elements = await fetchElements(job);
      streetsDone = true;
      const extra = await extraP;
      stage = 'parse';
      status(job, 'building the map');
      const parsed = parseRegion(elements, job.id, job.bbox, extra.buildings, extra.addresses, edits);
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
  }
}

async function pumpPrefetch() {
  if (prefetching) return;
  let job: Job | undefined;
  // Skip what's cached already or being loaded for real.
  while ((job = prefetchQueue.shift())) {
    if (queue.some((j) => j.kind === 'region' && j.id === job!.id)) continue;
    if ((await idbHas(OSM_STORE, regionKey(job.id))) && (await hasFootprints(job.id))) continue;
    break;
  }
  if (!job) return;
  prefetching = true;
  const j = job;
  const work = (async () => {
    if (!(await idbHas(OSM_STORE, regionKey(j.id)))) {
      // Start on a different server than the main lane, and give up sooner.
      const eps = [...CONFIG.overpassEndpoints.slice(1), CONFIG.overpassEndpoints[0]];
      const text = await runOverpass(regionQuery(j.bbox), eps, () => {}, 2, 8000);
      await idbPut(OSM_STORE, regionKey(j.id), text);
    }
    if (!(await hasFootprints(j.id))) await idbPut(OSM_STORE, footprintKey(j.id), await overtureRegion(j.bbox, () => {}));
  })();
  inflight.set(j.id, work);
  try {
    await work;
    ctx.postMessage({ type: 'prefetched', id: j.id });
  } catch {
    /* it'll be fetched for real if it's ever needed */
  } finally {
    inflight.delete(j.id);
    prefetching = false;
    setTimeout(pumpPrefetch, 300);
  }
}

async function hasFootprints(id: number) {
  const f = await idbGet<{ addresses?: unknown }>(OSM_STORE, footprintKey(id));
  return !!f?.addresses;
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
