/**
 * The loading screen: a progress bar and time estimate while regions (streets, places, buildings)
 * load. Stage durations are learned from earlier loads, so the estimate improves with use.
 */
type Stage = 'queued' | 'cache' | 'osm' | 'buildings' | 'parse';

interface Job {
  born: number;
  stage: Stage;
  stageStart: number;
  done: number;
  total: number;
  text: string;
}

/** Seconds: a whole Overpass download, one Overture tile, reading the cache, parsing. */
interface Averages {
  osm: number;
  tile: number;
  cache: number;
  parse: number;
}
const KEY = 'ws.loadAverages';
const TILES_PER_REGION = 9;

export function initLoading() {
  const el = document.getElementById('loadscreen')!;
  const bar = document.getElementById('load-bar')!;
  const pct = document.getElementById('load-pct')!;
  const stageEl = document.getElementById('load-stage')!;
  const etaEl = document.getElementById('load-eta')!;
  const avg: Averages = { osm: 35, tile: 0.4, cache: 0.6, parse: 1.5, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  const jobs = new Map<number, Job>();
  let batchStart = 0;
  let shownPct = 0;

  const learn = (k: keyof Averages, v: number) => {
    if (!(v > 0) || !isFinite(v)) return;
    avg[k] = avg[k] * 0.7 + v * 0.3;
    localStorage.setItem(KEY, JSON.stringify(avg));
  };
  /** Record how long the stage that is ending took. */
  const close = (j: Job, now: number) => {
    const s = (now - j.stageStart) / 1000;
    if (j.stage === 'osm') learn('osm', s);
    else if (j.stage === 'cache') learn('cache', s);
    else if (j.stage === 'parse') learn('parse', s);
    else if (j.stage === 'buildings' && j.done > 0) learn('tile', s / j.done);
  };

  /** Expected seconds left for one region. */
  const remaining = (j: Job, now: number) => {
    const el = (now - j.stageStart) / 1000;
    const left = (expected: number) => (el < expected ? expected - el : Math.max(1, el * 0.25));
    const tiles = TILES_PER_REGION * avg.tile;
    switch (j.stage) {
      case 'queued':
        return avg.osm + tiles + avg.parse;
      case 'cache':
        return left(avg.cache) + tiles + avg.parse;
      case 'osm':
        return left(avg.osm) + tiles + avg.parse;
      case 'buildings':
        return Math.max(0, j.total - j.done) * avg.tile + avg.parse;
      case 'parse':
        return left(avg.parse);
    }
  };

  const fmt = (s: number) => {
    s = Math.ceil(s);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  /** A new batch starts from zero (the bar only holds its ground within one batch). */
  const startBatch = (now: number) => {
    batchStart = now;
    shownPct = 0;
  };

  return {
    queued(id: number) {
      if (!jobs.size) startBatch(performance.now());
      if (!jobs.has(id)) jobs.set(id, { born: performance.now(), stage: 'queued', stageStart: performance.now(), done: 0, total: 0, text: '' });
    },
    status(id: number, stage: Stage, text: string, done = 0, total = 0) {
      const now = performance.now();
      let j = jobs.get(id);
      if (!j) {
        if (!jobs.size) startBatch(now);
        jobs.set(id, (j = { born: now, stage, stageStart: now, done, total, text }));
      }
      if (j.stage !== stage) {
        close(j, now);
        j.stage = stage;
        j.stageStart = now;
      }
      j.done = done;
      j.total = total;
      j.text = text;
    },
    finish(id: number) {
      const j = jobs.get(id);
      if (!j) return;
      close(j, performance.now());
      jobs.delete(id);
    },
    clear() {
      jobs.clear();
    },
    get active() {
      return jobs.size > 0;
    },
    /** Redraw; `holding` keeps the screen up while a new or resumed world waits for its first regions. */
    render(holding: boolean) {
      // Loads from the cache finish in well under a second: don't flash the screen for them.
      const t = performance.now();
      let slow = false;
      for (const j of jobs.values()) if (t - j.born > 900 || j.stage === 'osm' || j.stage === 'buildings') slow = true;
      const visible = slow || holding;
      el.classList.toggle('hidden', !visible);
      if (!visible) {
        shownPct = 0;
        return;
      }
      const now = performance.now();
      if (!jobs.size) {
        // Waiting for the first requests: nothing to measure yet.
        shownPct = 0;
        bar.style.width = '0%';
        pct.textContent = '';
        stageEl.textContent = 'Starting';
        etaEl.textContent = '';
        return;
      }
      let eta = 0;
      let current: Job | null = null;
      for (const j of jobs.values()) {
        eta += remaining(j, now);
        if (!current || (current.stage === 'queued' && j.stage !== 'queued')) current = j;
      }
      const spent = (now - batchStart) / 1000;
      const p = Math.min(0.99, spent / (spent + eta));
      // Never move backwards when an estimate grows.
      shownPct = Math.max(shownPct, p);
      bar.style.width = `${(shownPct * 100).toFixed(1)}%`;
      pct.textContent = `${Math.floor(shownPct * 100)}%`;
      const n = jobs.size > 1 ? ` · ${jobs.size} regions` : '';
      const st = current?.stage;
      stageEl.textContent =
        (st === 'buildings'
          ? `Buildings ${current!.done}/${current!.total}`
          : st === 'parse'
            ? 'Building the world'
            : st === 'osm' && /retry|waiting/.test(current!.text)
              ? `Streets and places (${current!.text})`
              : 'Streets and places') + n;
      etaEl.textContent = `${fmt(eta)} left`;
    },
  };
}
