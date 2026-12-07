/**
 * Boots the map, the UI and the two workers, and routes messages between them:
 *   sim worker   <-> main: commands, snapshots, stats, region requests
 *   loader worker <-> main: OSM downloads; parsed detail is forwarded to the sim (transferred)
 */
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { CONFIG } from './config';
import { idbDelete, idbGet, idbPut, SAVE_STORE } from './data/cache';
import { buffersOf } from './data/parse';
import { createMap, setLabels } from './render/map';
import { KIND_COLORS, RenderState, STAGE_COLORS, STATE_COLORS } from './render/layers';
import type { AnyMsg, ClockMsg, DebugMenuMsg, FamilyTreeMsg, FavoriteEntry, PeopleMsg, PersonRef, PlaceStatsMsg, RegionsMsg, SkipSummaryMsg, SnapshotMsg, StatsMsg, WorldStatsMsg } from './shared/messages';
import { KIND_NAMES } from './shared/types';
import { initControls } from './ui/controls';
import { initHud } from './ui/hud';
import { initSummary } from './ui/summary';
import { initInspector, type Selection } from './ui/inspector';
import { initDebug } from './ui/debug';
import { initNews } from './ui/news';
import { initDocks, initSpawn } from './ui/spawn';
import { worldOverview } from './ui/worldview';
import { initTree } from './ui/tree';
import { initPeoplePanel } from './ui/peoplePanel';
import { initWorld } from './ui/world';
import { parts } from './ui/people';

const { map, overlay } = createMap(document.getElementById('map')!);
const rs = new RenderState();
const sim = new Worker(new URL('./sim/simWorker.ts', import.meta.url), { type: 'module' });
const loader = new Worker(new URL('./data/loaderWorker.ts', import.meta.url), { type: 'module' });

let dirty = true;
let selection: Selection = null;
let followId: number | null = null;
let worldStart: [number, number] | null = null;
let picking = false;
/** A world exists (created or resumed); it is saved continuously. */
let live = false;
/** Bumped whenever the world is cleared, so a save of the old world is never written after it. */
let gen = 0;
let saveWaiters: (() => void)[] = [];
let pendingCamera: { center: [number, number]; zoom: number } | null = null;
const loading = new Map<string, string>();
const send = (m: AnyMsg, transfer: Transferable[] = []) => sim.postMessage(m, transfer);
/** Take the camera somewhere new; the clock waits there until it has loaded. */
function jump(to: { center: [number, number]; zoom: number; duration: number }) {
  map.flyTo(to);
  send({ type: 'waitForMap' });
}

// ---------------------------------------------------------------- UI pieces

const controls = initControls({
  speed: (value) => send({ type: 'speed', value }),
  pause: (paused) => send({ type: 'pause', paused }),
  skip: (span) => send({ type: 'skip', ...span }),
  cancelSkip: () => send({ type: 'cancelSkip' }),
});
const hud = initHud();
const summary = initSummary({
  selectPerson: (id) => select({ kind: 'person', id }),
  openTown: (id) => {
    tree.close();
    world.openPlace('town', id);
  },
  closed: () => send({ type: 'summaryClosed' }),
});
const spawn = initSpawn();
initDocks(['tools', 'inspector', 'hud']);
// The user's building-type corrections, applied to every later load.
const EDITS_KEY = 'ws.buildingEdits';
const buildingEdits: Record<number, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(EDITS_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const inspector = initInspector({
  selectPerson: (id) => select({ kind: 'person', id }),
  selectRegion: (id) => select({ kind: 'region', id }),
  selectBuilding: (id) => select({ kind: 'building', id }),
  follow: (id) => {
    followId = id;
    send({ type: 'follow', id });
    if (id != null && map.getZoom() < 15) map.easeTo({ zoom: 16 });
  },
  find: (id, pos) => findPerson(id, pos),
  favorite: (id, on) => send({ type: 'favorite', id, on }),
  debug: (target, id) => debugPanel.open(target, id),
  place: (id) => {
    tree.close();
    world.openPlace('town', id);
  },
  tree: (id) => {
    world.close();
    tree.open(id);
  },
  pin: (id, pinned) => send({ type: 'pin', id, pinned }),
  flyTo: (pos, zoom) => jump({ center: pos, zoom: zoom ?? map.getZoom(), duration: 1200 }),
  close: () => select(null),
  setKind: (id, kind) => setKind(id, kind),
});
loader.postMessage({ type: 'edits', edits: buildingEdits });

/** Correct a building's type (255 removes it), remembered for later loads. */
function setKind(id: number, kind: number) {
  buildingEdits[id] = kind;
  localStorage.setItem(EDITS_KEY, JSON.stringify(buildingEdits));
  loader.postMessage({ type: 'edits', edits: buildingEdits });
  rs.setBuildingKind(id, kind);
  send({ type: 'setKind', id, kind });
  if (kind === 255) select(null);
  dirty = true;
}

/** Waiting for a building to be clicked, for the debug panel. */
let pickBuilding: ((id: number, label: string) => void) | null = null;
const debugPanel = initDebug({
  request: (target, id) => send({ type: 'debugMenu', target, id }),
  run: (target, id, action, args) => {
    // Building types are the player's corrections, kept across loads.
    if (target === 'building' && (action === 'kind' || action === 'remove')) {
      setKind(id, action === 'remove' ? 255 : +(args.kind as number));
      if (action === 'remove') debugPanel.close();
      else send({ type: 'debugMenu', target, id });
      return;
    }
    if (target === 'person' && action === 'kill' && followId === id) {
      followId = null;
      inspector.setFollowed(null);
      send({ type: 'follow', id: null });
    }
    send({ type: 'debug', target, id, action, args });
  },
  search: (q, seq) => send({ type: 'searchPeople', q, seq }),
  pickBuilding: (done) => {
    pickBuilding = done;
    toast('Click a building');
  },
});

/** Follow someone and go to them: where they are on the map, or where their day has them. */
function findPerson(id: number, pos: [number, number] | null) {
  followId = id;
  inspector.setFollowed(id);
  send({ type: 'follow', id });
  const i = rs.snapshot ? rs.snapshot.ids.indexOf(id) : -1;
  const at: [number, number] | null = i >= 0 && rs.snapshot ? [rs.snapshot.pos[i * 2], rs.snapshot.pos[i * 2 + 1]] : pos;
  if (at) {
    flyingUntil = performance.now() + 1700;
    jump({ center: at, zoom: Math.max(16.5, map.getZoom()), duration: 1600 });
  }
}
/** While flying to someone, following doesn't pull the camera. */
let flyingUntil = 0;

const tree = initTree({
  select: (id) => select({ kind: 'person', id }),
  request: (id) => send({ type: 'familyTree', id }),
});
const people = initPeoplePanel({
  go: (e: FavoriteEntry) => {
    select({ kind: 'person', id: e.id });
    if (e.alive) findPerson(e.id, e.pos);
  },
  favorite: (id, on) => send({ type: 'favorite', id, on }),
  refresh: () => send({ type: 'favorites' }),
  search: (q, seq) => send({ type: 'searchPeople', q, seq }),
});
const world = initWorld({
  request: () => send({ type: 'worldStats' }),
  requestPlace: (kind, id, q, limit, sort, group) => send({ type: 'placeStats', kind, id, q, limit, sort, group }),
  selectPerson: (id) => select({ kind: 'person', id }),
  selectRegion: (id) => select({ kind: 'region', id }),
  selectBuilding: (id) => select({ kind: 'building', id }),
  flyTo: (pos) => jump({ center: pos, zoom: Math.max(12, map.getZoom()), duration: 1600 }),
  searchPeople: (q) => people.search(q),
});

const news = initNews({
  request: (after, follow) => send({ type: 'news', after, follow, limit: 300 }),
  selectPerson: (id) => select({ kind: 'person', id }),
  following: () => followId,
});

/** A favourite's news, as it happens: names are clickable. */
function note(ps: (string | PersonRef)[]) {
  const box = document.getElementById('toasts')!;
  const t = document.createElement('div');
  t.className = 'toast note';
  t.innerHTML = `<i class="heart">♥</i> ${parts(ps)}`;
  t.onclick = (e) => {
    const a = (e.target as HTMLElement).closest('[data-person]') as HTMLElement | null;
    if (a) select({ kind: 'person', id: +a.dataset.person! });
  };
  box.appendChild(t);
  while (box.children.length > 5) box.firstChild!.remove();
  setTimeout(() => t.remove(), 7000);
}

function select(s: Selection) {
  selection = s;
  tree.setSelected(s?.kind === 'person' ? s.id : null);
  rs.personPath = null;
  rs.personPos = null;
  rs.selectedBuilding = null;
  if (!s) {
    inspector.hide();
    if (followId != null) {
      followId = null;
      inspector.setFollowed(null);
      send({ type: 'follow', id: null });
    }
  } else if (s.kind === 'person') send({ type: 'inspectPerson', id: s.id });
  else if (s.kind === 'region') send({ type: 'inspectRegion', id: s.id });
  else {
    const fp = rs.footprint(s.id);
    if (fp) rs.selectedBuilding = { coords: fp };
    send({ type: 'inspectBuilding', id: s.id });
  }
  dirty = true;
}

function toast(text: string, kind: 'info' | 'warn' | 'error' = 'info', ms = 5000) {
  const box = document.getElementById('toasts')!;
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  box.appendChild(t);
  while (box.children.length > 4) box.firstChild!.remove();
  setTimeout(() => t.remove(), ms);
}

function modal(title: string, body: string, buttons: { label: string; primary?: boolean; run: () => void }[]) {
  const m = document.getElementById('modal')!;
  document.getElementById('modal-title')!.textContent = title;
  const bodyEl = document.getElementById('modal-body')!;
  bodyEl.textContent = body;
  bodyEl.hidden = !body;
  const btns = document.getElementById('modal-btns')!;
  btns.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.textContent = b.label;
    if (b.primary) el.classList.add('on');
    el.onclick = () => {
      m.classList.add('hidden');
      b.run();
    };
    btns.appendChild(el);
  }
  m.classList.remove('hidden');
}


// Layer toggles and legend, remembered across launches.
const LAYERS_KEY = 'ws.layers';
const layerPrefs: { labels: boolean } = { labels: true };
try {
  const saved = JSON.parse(localStorage.getItem(LAYERS_KEY) ?? '{}');
  const t = rs.toggles as unknown as Record<string, unknown>;
  for (const k of Object.keys(t)) if (k in saved && typeof saved[k] === typeof t[k]) t[k] = saved[k];
  if (Array.isArray(saved.kinds)) rs.toggles.kinds = rs.toggles.kinds.map((v, i) => (typeof saved.kinds[i] === 'boolean' ? saved.kinds[i] : v));
  if (typeof saved.labels === 'boolean') layerPrefs.labels = saved.labels;
} catch {
  /* defaults */
}
const saveLayers = () => localStorage.setItem(LAYERS_KEY, JSON.stringify({ ...rs.toggles, ...layerPrefs }));
const kindBox = document.getElementById('kind-toggles')!;
KIND_NAMES.forEach((name, k) => {
  const c = KIND_COLORS[k];
  const b = document.createElement('button');
  b.className = 'chip';
  b.innerHTML = `<i style="background:rgb(${c[0]},${c[1]},${c[2]})"></i>${name}`;
  b.classList.toggle('off', !rs.toggles.kinds[k]);
  b.onclick = () => {
    rs.toggles.kinds[k] = !rs.toggles.kinds[k];
    b.classList.toggle('off', !rs.toggles.kinds[k]);
    rs.refreshBuildingColors();
    saveLayers();
    dirty = true;
  };
  kindBox.appendChild(b);
});
const bindCheck = (id: string, initial: boolean, set: (v: boolean) => void) => {
  const el = document.getElementById(id) as HTMLInputElement;
  el.checked = initial;
  el.onchange = () => {
    set(el.checked);
    saveLayers();
    dirty = true;
  };
};
const tg = rs.toggles;
bindCheck('t-agents', tg.agents, (v) => (tg.agents = v));
bindCheck('t-outlines', tg.outlines, (v) => (tg.outlines = v));
bindCheck('t-roads', tg.roads, (v) => (tg.roads = v));
bindCheck('t-intercity', tg.interCity, (v) => (tg.interCity = v));
bindCheck('t-markers', tg.markers, (v) => (tg.markers = v));
bindCheck('t-flows', tg.flows, (v) => (tg.flows = v));
bindCheck('t-labels', layerPrefs.labels, (v) => setLabels(map, (layerPrefs.labels = v)));
const colorBy = document.getElementById('color-by') as HTMLSelectElement;
function drawLegend() {
  const byState = rs.toggles.colorBy === 'state';
  const names = byState
    ? ['Home', 'Travelling', 'Work', 'School', 'Leisure', 'Asleep', 'Migrating']
    : ['Infant', 'Child', 'Student', 'Adult', 'Retired'];
  const cols = byState ? STATE_COLORS : STAGE_COLORS;
  document.getElementById('agent-legend')!.innerHTML = names
    .map((n, i) => `<span><i style="background:rgb(${cols[i][0]},${cols[i][1]},${cols[i][2]})"></i>${n}</span>`)
    .join('');
}
colorBy.value = rs.toggles.colorBy;
colorBy.onchange = () => {
  rs.toggles.colorBy = colorBy.value as 'stage' | 'state';
  saveLayers();
  if (rs.snapshot) rs.setSnapshot(rs.snapshot);
  drawLegend();
  dirty = true;
};
drawLegend();

// World buttons.
document.getElementById('overview')!.onclick = () => worldOverview(map, rs.regionMsg);
document.getElementById('go-start')!.onclick = () => worldStart && jump({ center: worldStart, zoom: CONFIG.startZoom, duration: 1500 });
document.getElementById('quit')!.onclick = () => window.close();
document.getElementById('new-world')!.onclick = () =>
  modal('Clear world?', '', [
    { label: 'Cancel', run: () => {} },
    { label: 'Clear', primary: true, run: () => startPicker() },
  ]);

// Place search (Nominatim).
const search = document.getElementById('search') as HTMLInputElement;
const results = document.getElementById('search-results')!;
search.onkeydown = async (e) => {
  if (e.key !== 'Enter' || !search.value.trim()) return;
  results.innerHTML = '<div class="help">Searching…</div>';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(search.value)}`);
    const list = (await r.json()) as { display_name: string; lon: string; lat: string }[];
    results.innerHTML = '';
    if (!list.length) results.innerHTML = '<div class="help">Nothing found.</div>';
    for (const it of list) {
      const b = document.createElement('button');
      b.textContent = it.display_name;
      b.onclick = () => {
        jump({ center: [+it.lon, +it.lat], zoom: CONFIG.activateZoom + 0.5, duration: 2000 });
        results.innerHTML = '';
      };
      results.appendChild(b);
    }
  } catch {
    results.innerHTML = '<div class="help">Search failed</div>';
  }
};

// ---------------------------------------------------------------- start picker

const picker = document.getElementById('picker')!;
const pickSearch = document.getElementById('pick-search') as HTMLInputElement;
const pickResults = document.getElementById('pick-results')!;
const pickChoice = document.getElementById('pick-choice')!;
let pickName = '';

/** Clear the world and ask where the next one begins. */
function startPicker() {
  picking = true;
  live = false;
  gen++;
  worldStart = null;
  idbDelete(SAVE_STORE, 'world');
  idbDelete(SAVE_STORE, 'world-meta');
  send({ type: 'clear' });
  loader.postMessage({ type: 'prefetch', regions: [] });
  rs.clearAll();
  rs.pick = null;
  select(null);
  document.body.classList.add('picking');
  picker.classList.remove('hidden');
  pickChoice.classList.add('hidden');
  pickResults.innerHTML = '';
  pickSearch.value = '';
  spawn.set(false);
  map.flyTo({ center: [10, 25], zoom: 1.6, duration: 1200 });
  setTimeout(() => pickSearch.focus(), 50);
  dirty = true;
}

function setPick(ll: [number, number], name?: string) {
  rs.pick = ll;
  dirty = true;
  pickName = name ?? '';
  document.getElementById('pick-label')!.textContent = name || '…';
  document.getElementById('pick-coords')!.textContent = `${ll[1].toFixed(4)}°, ${ll[0].toFixed(4)}°`;
  pickChoice.classList.remove('hidden');
  if (!name) {
    const at = ll;
    fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=12&lat=${ll[1]}&lon=${ll[0]}`)
      .then((r) => r.json())
      .then((j: { address?: Record<string, string>; display_name?: string }) => {
        if (rs.pick !== at) return;
        const a = j.address ?? {};
        pickName = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? a.county ?? j.display_name?.split(',')[0] ?? '';
        const country = a.country ? `, ${a.country}` : '';
        document.getElementById('pick-label')!.textContent = pickName ? pickName + country : '';
      })
      .catch(() => (document.getElementById('pick-label')!.textContent = ''));
  }
}

pickSearch.onkeydown = async (e) => {
  if (e.key !== 'Enter' || !pickSearch.value.trim()) return;
  pickResults.innerHTML = '<div class="help">Searching…</div>';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(pickSearch.value)}`);
    const list = (await r.json()) as { display_name: string; lon: string; lat: string }[];
    pickResults.innerHTML = list.length ? '' : '<div class="help">Nothing found.</div>';
    for (const it of list) {
      const b = document.createElement('button');
      b.textContent = it.display_name;
      b.onclick = () => {
        const ll: [number, number] = [+it.lon, +it.lat];
        map.flyTo({ center: ll, zoom: 13.5, duration: 2000 });
        setPick(ll, it.display_name.split(',').slice(0, 2).join(','));
        pickResults.innerHTML = '';
      };
      pickResults.appendChild(b);
    }
  } catch {
    pickResults.innerHTML = '<div class="help">Search failed</div>';
  }
};

document.getElementById('pick-go')!.onclick = () => {
  if (!rs.pick) return;
  const ll = rs.pick;
  rs.pick = null;
  picking = false;
  document.body.classList.remove('picking');
  picker.classList.add('hidden');
  newWorld(ll);
};

// ---------------------------------------------------------------- world lifecycle

function newWorld(center: [number, number]) {
  worldStart = center;
  live = true;
  rs.clearAll();
  select(null);
  send({ type: 'newWorld', center });
  map.jumpTo({ center, zoom: CONFIG.startZoom });
  sendView();
}

function loadWorld(data: Record<string, unknown> & { ui?: { camera?: { center: [number, number]; zoom: number }; start?: [number, number] } }) {
  rs.clearAll();
  select(null);
  pendingCamera = data.ui?.camera ?? null;
  worldStart = data.ui?.start ?? data.ui?.camera?.center ?? null;
  picking = false;
  live = true;
  document.body.classList.remove('picking');
  picker.classList.add('hidden');
  send({ type: 'load', data });
}

/** Save the world now; resolves once it is on disk. */
function saveNow(): Promise<void> {
  if (!live) return Promise.resolve();
  return new Promise((resolve) => {
    saveWaiters.push(resolve);
    send({ type: 'save', gen });
  });
}

function saveBlob(data: Record<string, unknown>) {
  const c = map.getCenter();
  return { ...data, ui: { camera: { center: [c.lng, c.lat], zoom: map.getZoom() }, start: worldStart }, savedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------- sim worker

sim.onmessage = (e: MessageEvent<AnyMsg>) => {
  const m = e.data;
  switch (m.type) {
    case 'snapshot': {
      const s = m as SnapshotMsg & { follow: [number, number] | null };
      rs.setSnapshot(s);
      if (followId != null && s.follow) {
        if (performance.now() > flyingUntil) map.setCenter(s.follow);
        rs.personPos = s.follow;
      } else if (selection?.kind === 'person') {
        const id = selection.id;
        const i = s.ids.indexOf(id);
        rs.personPos = i >= 0 ? [s.pos[i * 2], s.pos[i * 2 + 1]] : rs.tripPos(id);
      }
      dirty = true;
      break;
    }
    case 'clock':
      controls.update(m as ClockMsg);
      break;
    case 'stats':
      hud.update(m as StatsMsg);
      people.setCount((m as StatsMsg).favorites);
      break;
    case 'familyTree':
      tree.show(m as FamilyTreeMsg);
      break;
    case 'favorites':
      people.favorites(m.list as FavoriteEntry[]);
      break;
    case 'people':
      if (m.seq < 0) debugPanel.people(m as PeopleMsg);
      else people.results(m as PeopleMsg);
      break;
    case 'news':
      news.show(m as never);
      break;
    case 'debugMenu':
      debugPanel.show(m as DebugMenuMsg);
      break;
    case 'debugDone':
      toast(m.text, m.ok ? 'info' : 'warn', 3500);
      debugPanel.done(m as never);
      break;
    case 'placeStats':
      world.place(m as PlaceStatsMsg);
      break;
    case 'worldStats':
      world.update(m as WorldStatsMsg);
      break;
    case 'note':
      note(m.parts);
      break;
    case 'spawned':
      if (m.ids?.length === 1) select({ kind: 'person', id: m.ids[0] });
      break;
    case 'regions':
      rs.regionMsg = m as RegionsMsg;
      dirty = true;
      break;
    case 'needRegion':
      loading.set(`region:${m.id}`, 'queued');
      loader.postMessage({ type: 'load', kind: 'region', id: m.id, bbox: m.bbox });
      break;
    case 'prefetch':
      loader.postMessage(m);
      break;
    case 'needTile':
      loading.set(`tile:${m.id}`, 'queued');
      loader.postMessage({ type: 'load', kind: 'tile', id: m.id, bbox: m.bbox });
      break;
    case 'regionActivated':
      break;
    case 'regionDeactivated':
      rs.removeRegion(m.id);
      loader.postMessage({ type: 'cancel', kind: 'region', id: m.id });
      if (loading.get(`region:${m.id}`) === 'queued') loading.delete(`region:${m.id}`);
      dirty = true;
      break;
    case 'personInfo':
      if (selection?.kind === 'person' && selection.id === m.id) {
        if (m.missing) inspector.missing('');
        else {
          inspector.show(m as never);
          rs.personPath = m.path ?? null;
          if (m.pos && !rs.personPos) rs.personPos = m.pos;
          dirty = true;
        }
      }
      break;
    case 'regionInfo':
    case 'buildingInfo':
      if (selection && selection.id === m.id && selection.kind === (m.type === 'regionInfo' ? 'region' : 'building')) inspector.show(m as never);
      break;
    case 'skipSummary':
      summary.show(m as SkipSummaryMsg);
      break;
    case 'toast':
      toast(m.text, m.kind);
      break;
    case 'saveData': {
      const waiters = saveWaiters;
      saveWaiters = [];
      const done = () => waiters.forEach((w) => w());
      if (m.gen !== gen || !live) done();
      else {
        idbPut(SAVE_STORE, 'world', saveBlob(m.data)).then(() => {
          if (saveAsked) lastSaveMs = performance.now() - saveAsked;
          done();
        });
      }
      break;
    }
    case 'loaded':
      if (!m.ok) {
        toast(`Load failed: ${m.reason}`, 'error');
        startPicker();
      } else {
        if (pendingCamera) map.jumpTo(pendingCamera);
        pendingCamera = null;
        sendView();
      }
      break;
  }
};

// ---------------------------------------------------------------- loader worker

loader.onmessage = (e: MessageEvent<AnyMsg>) => {
  const m = e.data;
  const key = `${m.kind}:${m.id}`;
  switch (m.type) {
    case 'status':
      if (m.text === 'done') loading.delete(key);
      else {
        loading.set(key, m.text);
      }
      break;
    case 'loaded':
      loading.delete(key);
      if (m.kind === 'region') {
        rs.addRegion(m.render);
        send({ type: 'regionData', payload: m.sim }, buffersOf(m.sim));
      } else {
        rs.tiles.set(m.id, m.render);
        send({ type: 'tileData', payload: m.sim }, buffersOf(m.sim));
      }
      dirty = true;
      break;
    case 'failed':
      loading.delete(key);
      send({ type: m.kind === 'region' ? 'regionFailed' : 'tileFailed', id: m.id, reason: m.reason });
      break;
  }
};

// ---------------------------------------------------------------- map interaction

let viewTimer = 0;
function sendView() {
  const b = map.getBounds();
  const c = map.getCenter();
  send({ type: 'view', bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zoom: map.getZoom(), center: [c.lng, c.lat] });
}
map.on('move', () => {
  rs.zoom = map.getZoom();
  const vb = map.getBounds();
  rs.view = [vb.getWest(), vb.getSouth(), vb.getEast(), vb.getNorth()];
  dirty = true;
  clearTimeout(viewTimer);
  viewTimer = window.setTimeout(sendView, 250);
});
map.on('dragstart', () => {
  if (followId != null) {
    followId = null;
    inspector.setFollowed(null);
    send({ type: 'follow', id: null });
    if (selection?.kind === 'person') send({ type: 'inspectPerson', id: selection.id });
  }
});

map.on('click', (e) => {
  if (picking) {
    setPick([e.lngLat.lng, e.lngLat.lat]);
    return;
  }
  const info = overlay.pickObject({ x: e.point.x, y: e.point.y, radius: 5 });
  const layerId = info?.layer?.id ?? '';
  const ll: [number, number] = [e.lngLat.lng, e.lngLat.lat];
  let buildingId: number | undefined;
  if (layerId.startsWith('bld-') && info) {
    const g = rs.regions.get(+layerId.slice(4));
    if (g && rs.toggles.kinds[g.p.bKind[info.index]]) buildingId = g.p.bIds[info.index];
  }
  if (pickBuilding) {
    if (buildingId == null) return toast('Click a building', 'info', 2000);
    const done = pickBuilding;
    pickBuilding = null;
    const g = rs.regions.get(+layerId.slice(4));
    done(buildingId, g ? KIND_NAMES[g.p.bKind[info!.index]] ?? 'Building' : 'Building');
    return;
  }
  if (spawn.on) {
    send({ type: 'spawn', lng: ll[0], lat: ll[1], buildingId, ...spawn.options() });
    spawn.clear();
    return;
  }
  const picked = info ? rs.pickedPerson(layerId, info.index) : null;
  if (picked != null) select({ kind: 'person', id: picked });
  else if (layerId === 'region-markers' && info && rs.regionMsg) {
    tree.close();
    world.openPlace('town', rs.regionMsg.towns.ids[info.object as number]);
  }
  else if (buildingId != null) select({ kind: 'building', id: buildingId });
  else {
    const rid = Math.floor((ll[1] + 90) / CONFIG.regionSizeDeg + 1e-9) * Math.round(360 / CONFIG.regionSizeDeg) + Math.floor((ll[0] + 180) / CONFIG.regionSizeDeg + 1e-9);
    select({ kind: 'region', id: rid });
  }
});

// Keep the inspector live (not while skipping years: the skip screen covers it).
const skipping = () => document.body.classList.contains('skipping');
setInterval(() => {
  if (!selection || skipping()) return;
  if (selection.kind === 'person') send({ type: 'inspectPerson', id: selection.id });
  else if (selection.kind === 'region') send({ type: 'inspectRegion', id: selection.id });
  else send({ type: 'inspectBuilding', id: selection.id });
}, 1000);

// The world is saved continuously, and once more when the window closes (electron/main.ts). A big
// world takes a while to write, so it's saved less often (never more than 5% of the time), and not
// while skipping years (the skip saves when it ends).
let lastSaveMs = 0, saveAsked = 0, lastSaveAt = performance.now(), wasSkipping = false;
setInterval(() => {
  const now = performance.now();
  if (skipping()) {
    wasSkipping = true;
    return;
  }
  if (wasSkipping || now - lastSaveAt >= Math.max(15000, lastSaveMs * 20)) {
    wasSkipping = false;
    lastSaveAt = now;
    saveAsked = now;
    void saveNow();
  }
}, 1000);

function frame() {
  if (dirty) {
    dirty = false;
    overlay.setProps({ layers: rs.layers() });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- start

// If the map never finishes loading (seen once after a dev-server dependency rebuild), reload once.
const loadWatchdog = setTimeout(() => {
  if (sessionStorage.getItem('ws.reloaded')) return;
  sessionStorage.setItem('ws.reloaded', '1');
  location.reload();
}, 20000);

map.once('load', async () => {
  setLabels(map, layerPrefs.labels);
  // Left behind by the retired from-scratch mode.
  idbDelete(SAVE_STORE, 'scratch');
  for (const k of ['ws.mode', 'ws.kinds.scratch']) localStorage.removeItem(k);
  clearTimeout(loadWatchdog);
  sessionStorage.removeItem('ws.reloaded');
  const saved = await idbGet<string | Record<string, unknown>>(SAVE_STORE, 'world');
  if (!saved) return startPicker();
  try {
    loadWorld(typeof saved === 'string' ? JSON.parse(saved) : (saved as never));
  } catch {
    startPicker();
  }
});

// Debug handle; the window's close handler calls saveNow().
(window as unknown as { worldSim: unknown }).worldSim = { map, rs, send, saveNow, loading, select };
