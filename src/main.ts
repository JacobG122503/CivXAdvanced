/**
 * Boots the map, the UI and the two workers, and routes messages between them:
 *   sim worker   <-> main: commands, snapshots, stats, region requests
 *   loader worker <-> main: OSM downloads; parsed detail is forwarded to the sim (transferred)
 */
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { CONFIG } from './config';
import { idbGet, idbPut, SAVE_STORE } from './data/cache';
import { buffersOf, type OsmElement } from './data/parse';
import { createMap, setLabels } from './render/map';
import { fmt, KIND_COLORS, RenderState, STAGE_COLORS, STATE_COLORS } from './render/layers';
import type { AnyMsg, RegionsMsg, SnapshotMsg, StatsMsg } from './shared/messages';
import { KIND_NAMES, type BBox } from './shared/types';
import { initControls } from './ui/controls';
import { initHud } from './ui/hud';
import { initInspector, type Selection } from './ui/inspector';
import { initTools } from './ui/spawn';
import { worldOverview } from './ui/worldview';

const { map, overlay } = createMap(document.getElementById('map')!);
const rs = new RenderState();
const sim = new Worker(new URL('./sim/simWorker.ts', import.meta.url), { type: 'module' });
const loader = new Worker(new URL('./data/loaderWorker.ts', import.meta.url), { type: 'module' });

let dirty = true;
let selection: Selection = null;
let followId: number | null = null;
let lastStats: StatsMsg | null = null;
let worldStart: [number, number] | null = null;
let picking = false;
let pendingCamera: { center: [number, number]; zoom: number } | null = null;
const loading = new Map<string, string>();
const send = (m: AnyMsg, transfer: Transferable[] = []) => sim.postMessage(m, transfer);

// ---------------------------------------------------------------- UI pieces

const controls = initControls(
  (i) => send({ type: 'speed', index: i }),
  (p) => send({ type: 'pause', paused: p }),
);
const hud = initHud();
const tools = initTools(
  (t) => {
    if (t !== 'route') {
      rs.route = { drive: null, walk: null, a: null, b: null };
      dirty = true;
    }
  },
  (n) => {
    const c = map.getCenter();
    send({ type: 'seed', n, lng: c.lng, lat: c.lat });
  },
);
const inspector = initInspector({
  selectPerson: (id) => select({ kind: 'person', id }),
  selectRegion: (id) => select({ kind: 'region', id }),
  selectBuilding: (id) => select({ kind: 'building', id }),
  follow: (id) => {
    followId = id;
    send({ type: 'follow', id });
    if (id != null && map.getZoom() < 15) map.easeTo({ zoom: 16 });
  },
  pin: (id, pinned) => send({ type: 'pin', id, pinned }),
  flyTo: (pos, zoom) => map.flyTo({ center: pos, zoom: zoom ?? map.getZoom(), duration: 1200 }),
  close: () => select(null),
});

function select(s: Selection) {
  selection = s;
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

function loadingText(): string {
  if (!loading.size) return '';
  const entries = [...loading];
  const [k, v] = entries.find(([, t]) => t !== 'queued') ?? entries[0];
  const what = k.startsWith('region') ? 'region' : 'inter-city roads';
  return `Loading ${what}: ${v}${loading.size > 1 ? ` (+${loading.size - 1} queued)` : ''}`;
}
function refreshLoading() {
  document.getElementById('loading')!.textContent = loadingText();
}

// Layer toggles and legend.
const kindBox = document.getElementById('kind-toggles')!;
KIND_NAMES.forEach((name, k) => {
  const c = KIND_COLORS[k];
  const b = document.createElement('button');
  b.className = 'chip';
  b.innerHTML = `<i style="background:rgb(${c[0]},${c[1]},${c[2]})"></i>${name}`;
  b.onclick = () => {
    rs.toggles.kinds[k] = !rs.toggles.kinds[k];
    b.classList.toggle('off', !rs.toggles.kinds[k]);
    rs.refreshBuildingColors();
    dirty = true;
  };
  kindBox.appendChild(b);
});
const bindCheck = (id: string, set: (v: boolean) => void) => {
  const el = document.getElementById(id) as HTMLInputElement;
  el.onchange = () => {
    set(el.checked);
    dirty = true;
  };
};
bindCheck('t-agents', (v) => (rs.toggles.agents = v));
bindCheck('t-roads', (v) => (rs.toggles.roads = v));
bindCheck('t-intercity', (v) => (rs.toggles.interCity = v));
bindCheck('t-markers', (v) => (rs.toggles.markers = v));
bindCheck('t-flows', (v) => (rs.toggles.flows = v));
bindCheck('t-labels', (v) => setLabels(map, v));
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
colorBy.onchange = () => {
  rs.toggles.colorBy = colorBy.value as 'stage' | 'state';
  if (rs.snapshot) rs.setSnapshot(rs.snapshot);
  drawLegend();
  dirty = true;
};
drawLegend();

// World buttons.
document.getElementById('overview')!.onclick = () => worldOverview(map, rs.regionMsg);
document.getElementById('go-start')!.onclick = () => worldStart && map.flyTo({ center: worldStart, zoom: CONFIG.startZoom, duration: 1500 });
document.getElementById('save')!.onclick = () => send({ type: 'save', reason: 'save' });
document.getElementById('export')!.onclick = () => send({ type: 'save', reason: 'export' });
document.getElementById('import')!.onclick = () => (document.getElementById('file-world') as HTMLInputElement).click();
document.getElementById('import-osm')!.onclick = () => (document.getElementById('file-osm') as HTMLInputElement).click();
document.getElementById('new-world')!.onclick = () =>
  modal('Clear world?', '', [
    { label: 'Cancel', run: () => {} },
    { label: 'Clear', primary: true, run: () => startPicker() },
  ]);

(document.getElementById('file-world') as HTMLInputElement).onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  try {
    loadWorld(JSON.parse(await f.text()));
  } catch (err) {
    toast(`Invalid file: ${(err as Error).message}`, 'error');
  }
};
(document.getElementById('file-osm') as HTMLInputElement).onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  try {
    const text = await f.text();
    const elements = text.trimStart().startsWith('{') ? (JSON.parse(text).elements as OsmElement[]) : parseOsmXml(text);
    let w = 180, s = 90, ea = -180, n = -90;
    for (const el of elements)
      if (el.type === 'node') {
        const nd = el as { lon: number; lat: number };
        w = Math.min(w, nd.lon);
        ea = Math.max(ea, nd.lon);
        s = Math.min(s, nd.lat);
        n = Math.max(n, nd.lat);
      }
    loader.postMessage({ type: 'extract', elements, bounds: [w, s, ea, n] as BBox });
  } catch (err) {
    toast(`Invalid extract: ${(err as Error).message}`, 'error');
  }
};

function parseOsmXml(text: string): OsmElement[] {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const out: OsmElement[] = [];
  const tags = (el: Element) => {
    const t: Record<string, string> = {};
    for (const tg of el.getElementsByTagName('tag')) t[tg.getAttribute('k')!] = tg.getAttribute('v')!;
    return Object.keys(t).length ? t : undefined;
  };
  for (const nd of doc.getElementsByTagName('node'))
    out.push({ type: 'node', id: +nd.getAttribute('id')!, lat: +nd.getAttribute('lat')!, lon: +nd.getAttribute('lon')!, tags: tags(nd) });
  for (const w of doc.getElementsByTagName('way'))
    out.push({ type: 'way', id: +w.getAttribute('id')!, nodes: [...w.getElementsByTagName('nd')].map((x) => +x.getAttribute('ref')!), tags: tags(w) });
  return out;
}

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
        map.flyTo({ center: [+it.lon, +it.lat], zoom: CONFIG.activateZoom + 0.5, duration: 2000 });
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
  worldStart = null;
  send({ type: 'clear' });
  rs.clearAll();
  rs.pick = null;
  select(null);
  document.body.classList.add('picking');
  picker.classList.remove('hidden');
  pickChoice.classList.add('hidden');
  pickResults.innerHTML = '';
  pickSearch.value = '';
  tools.set('inspect');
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
  document.body.classList.remove('picking');
  picker.classList.add('hidden');
  send({ type: 'load', data });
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
        map.setCenter(s.follow);
        rs.personPos = s.follow;
      } else if (selection?.kind === 'person') {
        const id = selection.id;
        const i = s.ids.indexOf(id);
        rs.personPos = i >= 0 ? [s.pos[i * 2], s.pos[i * 2 + 1]] : null;
      }
      dirty = true;
      break;
    }
    case 'stats':
      lastStats = m as StatsMsg;
      controls.update(lastStats);
      hud.update(lastStats, loadingText());
      break;
    case 'regions':
      rs.regionMsg = m as RegionsMsg;
      dirty = true;
      break;
    case 'needRegion':
      loading.set(`region:${m.id}`, 'queued');
      refreshLoading();
      loader.postMessage({ type: 'load', kind: 'region', id: m.id, bbox: m.bbox });
      break;
    case 'needTile':
      loading.set(`tile:${m.id}`, 'queued');
      refreshLoading();
      loader.postMessage({ type: 'load', kind: 'tile', id: m.id, bbox: m.bbox });
      break;
    case 'regionActivated':
      break;
    case 'regionDeactivated':
      rs.removeRegion(m.id);
      loader.postMessage({ type: 'cancel', kind: 'region', id: m.id });
      dirty = true;
      break;
    case 'personInfo':
      if (selection?.kind === 'person' && selection.id === m.id) {
        if (m.missing) inspector.missing('Moved to an aggregate region');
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
    case 'routeResult':
      if (!m.ok) toast(m.reason, 'warn');
      else {
        rs.route.drive = m.drive?.pts ?? null;
        rs.route.walk = m.walk?.pts ?? null;
        const d = m.drive, w = m.walk;
        toast(
          `${d ? `Drive ${(d.dist / 1000).toFixed(2)} km, ${Math.round(d.time / 60)} min` : 'No drive route'} · ${w ? `walk ${(w.dist / 1000).toFixed(2)} km, ${Math.round(w.time / 60)} min` : 'no walk route'} · A* ${m.ms.toFixed(1)} ms`,
        );
        dirty = true;
      }
      break;
    case 'spawned':
      if (m.ids?.length && tools.tool === 'spawn') select({ kind: 'person', id: m.ids[0] });
      break;
    case 'toast':
      toast(m.text, m.kind);
      break;
    case 'saveData': {
      const blob = saveBlob(m.data);
      if (m.reason === 'export') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(blob)], { type: 'application/json' }));
        a.download = `world-sim-${lastStats?.year ?? 'save'}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      } else {
        const text = JSON.stringify(blob);
        idbPut(SAVE_STORE, 'world', text).then(() => {
          idbPut(SAVE_STORE, 'world-meta', { year: lastStats?.year, pop: lastStats?.worldPop, savedAt: blob.savedAt });
          if (m.reason === 'save') toast('Saved');
        });
      }
      break;
    }
    case 'loaded':
      if (!m.ok) toast(`Load failed: ${m.reason}`, 'error');
      else {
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
      else loading.set(key, m.text);
      refreshLoading();
      break;
    case 'loaded':
      loading.delete(key);
      refreshLoading();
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
      refreshLoading();
      send({ type: m.kind === 'region' ? 'regionFailed' : 'tileFailed', id: m.id, reason: m.reason });
      if (m.kind === 'tile') toast(`Inter-city tile failed: ${m.reason}`, 'warn');
      break;
    case 'extractReady':
      toast(`Extract loaded: ${fmt(m.count)} elements`);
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
  const tool = tools.tool;
  if (tool === 'spawn') {
    send({ type: 'spawn', lng: ll[0], lat: ll[1], buildingId, ...tools.spawnOptions() });
    return;
  }
  if (tool === 'route') {
    const r = rs.route;
    if (!r.a || r.b) {
      rs.route = { drive: null, walk: null, a: ll, b: null };
    } else {
      r.b = ll;
      send({ type: 'route', a: r.a, b: ll });
    }
    dirty = true;
    return;
  }
  if (layerId === 'agents' && info && rs.snapshot) select({ kind: 'person', id: rs.snapshot.ids[info.index] });
  else if (layerId === 'region-markers' && info && rs.regionMsg) select({ kind: 'region', id: rs.regionMsg.ids[info.object as number] });
  else if (buildingId != null) select({ kind: 'building', id: buildingId });
  else {
    const rid = Math.floor((ll[1] + 90) / CONFIG.regionSizeDeg + 1e-9) * Math.round(360 / CONFIG.regionSizeDeg) + Math.floor((ll[0] + 180) / CONFIG.regionSizeDeg + 1e-9);
    select({ kind: 'region', id: rid });
  }
});

// Keep the inspector live.
setInterval(() => {
  if (!selection) return;
  if (selection.kind === 'person') send({ type: 'inspectPerson', id: selection.id });
  else if (selection.kind === 'region') send({ type: 'inspectRegion', id: selection.id });
  else send({ type: 'inspectBuilding', id: selection.id });
}, 1000);

// Autosave every two minutes.
setInterval(() => {
  if (!picking && lastStats && lastStats.worldPop > 0) send({ type: 'save', reason: 'auto' });
}, 120000);

function frame() {
  if (dirty) {
    dirty = false;
    overlay.setProps({ layers: rs.layers() });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- start

map.once('load', async () => {
  const fresh = new URLSearchParams(location.search).has('new');
  const meta = fresh ? undefined : await idbGet<{ year: number; pop: number; savedAt: string }>(SAVE_STORE, 'world-meta');
  if (meta) {
    modal(
      'Saved world',
      `Year ${meta.year} · ${fmt(meta.pop ?? 0)} people · ${new Date(meta.savedAt).toLocaleString()}`,
      [
        { label: 'New world', run: () => startPicker() },
        {
          label: 'Resume',
          primary: true,
          run: async () => {
            const text = await idbGet<string>(SAVE_STORE, 'world');
            if (text) loadWorld(JSON.parse(text));
            else startPicker();
          },
        },
      ],
    );
  } else startPicker();
});

// Handle for debugging from the browser console.
(window as unknown as { worldSim: unknown }).worldSim = { map, rs, send };
