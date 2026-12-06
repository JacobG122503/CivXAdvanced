/**
 * The world panel: the big picture, places, favourites, records, names, and the chronicle of it
 * all; and the full view of any one town or country.
 */
import type { BizInfo, EconSummary, GovInfo, PlaceStatsMsg, Series, WorldStatsMsg } from '../shared/messages';
import { fmt, STAGE_COLORS } from '../render/layers';
import { chip, esc, parts, usd } from './people';

export interface WorldActions {
  request(): void;
  requestPlace(kind: PlaceKind, id: number, q: string, limit: number, sort: string, group: string): void;
  selectPerson(id: number): void;
  selectRegion(id: number): void;
  selectBuilding(id: number): void;
  flyTo(pos: [number, number]): void;
  searchPeople(q: string): void;
}

type PlaceKind = 'town' | 'country' | 'group';
type PlaceRef = { kind: PlaceKind; id: number; group?: string };

/** A tile, a bar or a slice that opens the group of people behind it. */
const g = (key: string) => `data-group="${esc(key)}"`;
const enc = (x: string) => encodeURIComponent(x);

const TABS = ['Overview', 'Economy', 'Places', 'Favorites', 'Records', 'Names', 'Chronicle'] as const;
type Tab = (typeof TABS)[number];
const STAGE_NAMES = ['Babies', 'Children', 'Students', 'Adults', 'Retired'];

const num = (n: number) => Math.round(n).toLocaleString('en-US');

/** "Nice" axis ticks from 0 to max. */
function ticks(max: number, n = 4): number[] {
  if (max <= 0) return [0];
  const raw = max / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(v);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** How a chart's values read: a count, money, a share, a factor against normal. */
type Unit = 'num' | 'usd' | 'pct' | 'idx';
const valText = (v: number, u: Unit) => (u === 'usd' ? usd(v) : u === 'pct' ? `${(v * 100).toFixed(1)}%` : u === 'idx' ? `×${v.toFixed(2)}` : num(v));
const tickText = (v: number, u: Unit) => (u === 'usd' ? usd(v) : u === 'pct' ? `${+(v * 100).toFixed(1)}%` : u === 'idx' ? v.toFixed(1) : fmt(v));

/** "Nice" ticks spanning lo..hi (lo may be below zero). */
function ticksSpan(lo: number, hi: number, n = 4): number[] {
  if (lo >= 0) return ticks(hi, n);
  const raw = (hi - lo) / n || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.999; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  return out;
}

/** Data behind each chart on screen, for the pointer readout. */
const charts = new Map<string, { xs: number[]; vs: number[]; unit: Unit; label: string }>();

/** A line chart of yearly figures, with a crosshair readout. */
function lineChart(id: string, xs: number[], vs: number[], unit: Unit, label: string): string {
  // Money and prices start when first counted, not at zero.
  if (unit === 'usd' || unit === 'idx') {
    let i = 0;
    while (i < vs.length - 1 && vs[i] <= 0) i++;
    if (i) (xs = xs.slice(i)), (vs = vs.slice(i));
  }
  if (xs.length === 1) (xs = [xs[0] - 1, xs[0]]), (vs = [unit === 'num' ? 0 : vs[0], vs[0]]);
  if (xs.length < 2) return '<div class="dim">—</div>';
  charts.set(id, { xs, vs, unit, label });
  const W = 560, H = 170, L = 48, R = 8, T = 10, B = 22;
  let lo = 0, hi = 0;
  for (const v of vs) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  const ys = ticksSpan(lo, Math.max(hi, unit === 'pct' ? 0.01 : unit === 'idx' ? 1 : 1));
  const bot = ys[0], top = ys[ys.length - 1];
  const x0 = xs[0], x1 = xs[xs.length - 1];
  const X = (y: number) => L + ((y - x0) / Math.max(1, x1 - x0)) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - bot) / Math.max(1e-9, top - bot)) * (H - T - B);
  const pts = xs.map((x, i) => `${X(x).toFixed(1)},${Y(vs[i]).toFixed(1)}`).join(' ');
  const grid = ys
    .map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid${v === 0 && bot < 0 ? ' zero' : ''}"/><text x="${L - 6}" y="${Y(v) + 3.5}" text-anchor="end">${tickText(v, unit)}</text>`)
    .join('');
  const span = x1 - x0;
  const xt = [x0, Math.round(x0 + span / 2), x1].filter((v, i, a) => a.indexOf(v) === i);
  const xl = xt.map((y) => `<text x="${X(y)}" y="${H - 6}" text-anchor="middle">${y}</text>`).join('');
  const base = Y(Math.max(0, bot));
  return `<div class="popchart" data-chart="${id}" data-x0="${x0}" data-x1="${x1}" data-l="${L}" data-r="${R}" data-w="${W}">
    <svg viewBox="0 0 ${W} ${H}">${grid}${xl}
      <polygon points="${X(x0)},${base} ${pts} ${X(x1)},${base}" class="area"/>
      <polyline points="${pts}" class="line"/>
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="dotm" r="4" visibility="hidden"/>
    </svg><div class="ctip" hidden></div></div>`;
}

const popChart = (h: { year: number; pop: number }[], id = 'pop') => lineChart(id, h.map((x) => x.year), h.map((x) => x.pop), 'num', 'people');

/** Series a chart can switch between: key, button label, unit, readout label. */
const TOWN_SERIES: [string, string, Unit, string][] = [
  ['pop', 'Population', 'num', 'people'],
  ['inc', 'Income', 'usd', 'median income'],
  ['worth', 'Wealth', 'usd', 'median net worth'],
  ['unemp', 'Unemployment', 'pct', 'out of work'],
  ['price', 'Home prices', 'idx', 'home prices vs. normal'],
];
const WORLD_SERIES: [string, string, Unit, string][] = [
  ['growth', 'Growth', 'pct', 'economic growth'],
  ['infl', 'Inflation', 'pct', 'inflation'],
  ['stock', 'Stocks', 'num', 'stock index'],
  ['inc', 'Income', 'usd', 'median income'],
  ['worth', 'Wealth', 'usd', 'median net worth'],
  ['unemp', 'Unemployment', 'pct', 'out of work'],
  ['price', 'Home prices', 'idx', 'home prices vs. normal'],
  ['crime', 'Crime', 'num', 'crimes per 1,000 people'],
];
const seriesSeg = (scope: string, list: [string, string, Unit, string][], on: string, has: (k: string) => boolean) =>
  `<div class="seg series-seg">${list.filter(([k]) => has(k)).map(([k, l]) => `<button data-series="${scope}:${k}" class="${on === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;

/** A business on a line: name (to its building), what it is, staff, owner. */
const bizRow = (b: BizInfo) =>
  `<div class="bizrow"><div class="bz-top"><span class="bz-name">${b.building ? `<a class="link" data-building="${b.building}">${esc(b.name)}</a>` : esc(b.name)}</span>${b.owner ? chip(b.owner) : ''}</div><div class="dim">${esc(b.sector)} · ${num(b.staff)} staff · since ${b.founded}${b.gen > 1 ? ` · generation ${b.gen}` : ''}</div></div>`;

/** A town's government: the mayor, the tax, where the money goes and what it buys. */
function govBlock(gv: GovInfo): string {
  const area = gv.areas
    .map((name, i) => `<div class="hb"><span class="hl">${esc(name)}</span><span class="ht"><i style="width:${Math.min(100, gv.spend[i] * 200)}%"></i></span><span class="hv">${Math.round(gv.spend[i] * 100)}% <small class="${gv.q[i] < 0.9 ? 'warn' : ''}">×${gv.q[i].toFixed(2)}</small></span></div>`)
    .join('');
  return `<div class="cols">
      <section><dl class="kv">
        <dt>Mayor</dt><dd>${gv.mayor ? `${chip(gv.mayor)} <span class="dim">since ${gv.since}${gv.terms > 1 ? ` · ${gv.terms} terms` : ''}</span>` : '—'}</dd>
        ${gv.mayor ? `<dt>Next election</dt><dd>${gv.next}</dd>` : ''}
        <dt>Local tax</dt><dd>${(gv.tax * 100).toFixed(1)}% of income</dd>
        <dt>Budget</dt><dd>${usd(gv.revenue)} a year${gv.treasury > 0.5 ? ` <span class="dim">· ${usd(gv.treasury)} saved</span>` : ''}</dd>
        <dt>Crimes</dt><dd>${num(gv.crimes)} last year</dd>
        ${gv.past.length ? `<dt>Before</dt><dd>${gv.past.map((r) => chip(r)).join(' ')}</dd>` : ''}
      </dl></section>
      <section><h3>Spending · quality</h3><div class="hbars">${area}</div></section>
    </div>`;
}

/** A long history thinned to what a chart can show (the last point kept). */
function thin<T>(h: T[], n = 800): T[] {
  if (h.length <= n) return h;
  const step = h.length / n;
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(h[Math.floor(i * step)]);
  out.push(h[h.length - 1]);
  return out;
}

const bars = (rows: { label: string; value: number; extra?: string; attrs?: string }[], total?: number) => {
  if (!rows.length) return '<div class="dim">—</div>';
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="hbars">${rows
    .map(
      (r) => `<div class="hb" ${r.attrs ?? ''}><span class="hl">${r.label}</span><span class="ht"><i style="width:${(r.value / max) * 100}%"></i></span><span class="hv">${num(r.value)}${
        total ? ` <small>${((r.value / total) * 100).toFixed(r.value / total < 0.1 ? 1 : 0)}%</small>` : ''
      }${r.extra ?? ''}</span></div>`,
    )
    .join('')}</div>`;
};

/** Bars of money amounts (wealth percentiles, pay by job). */
const moneyBars = (rows: { label: string; value: number; extra?: string; attrs?: string }[]) => {
  if (!rows.length) return '<div class="dim">—</div>';
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
  return `<div class="hbars">${rows
    .map(
      (r) => `<div class="hb" ${r.attrs ?? ''}><span class="hl">${r.label}</span><span class="ht"><i class="${r.value < 0 ? 'neg' : ''}" style="width:${(Math.abs(r.value) / max) * 100}%"></i></span><span class="hv">${usd(r.value)}${r.extra ?? ''}</span></div>`,
    )
    .join('')}</div>`;
};

const EDU_LABELS = ['No diploma', 'High school', "Bachelor's", "Master's", 'Doctorate'];

/** Money, work and schooling for the world, a town, a country or any group. */
function econBlock(e: EconSummary | undefined, compact = false): string {
  if (!e || !e.adults) return compact ? '' : '<div class="dim">—</div>';
  const tile = (v: string, k: string, key = '') => `<div class="tile" ${key ? g(key) : ''}><b>${v}</b><span>${k}</span></div>`;
  const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
  const pl = e.place;
  const eduTotal = e.edu.reduce((a, b) => a + b, 0);
  const sectors = e.sectors
    .map((count, s) => ({ s, count }))
    .filter((x) => x.s > 0 && x.count > 0)
    .sort((a, b) => b.count - a.count);
  const pcts = ['10th', '25th', 'Median', '75th', '90th', '99th'];
  const ranked = (title: string, list: EconSummary['richest'], suffix: string) =>
    list.length ? `<section><h3>${title}</h3><div class="records">${list.map((x) => `<div class="rec rec2"><span class="rp">${chip(x.ref)}</span><span class="rv">${usd(x.v)}${suffix}</span></div>`).join('')}</div></section>` : '';
  return `<div class="tiles four">
      ${tile(usd(e.medianWage), 'median pay a year', 'working')}
      ${tile(usd(e.medianIncome), 'median income a year')}
      ${tile(usd(e.totalWealth), 'total savings')}
      ${tile(e.gini.toFixed(2), 'income inequality (Gini)')}
      ${tile(pct(e.working, e.adults - e.retired - e.studying), 'of adults working', 'working')}
      ${tile(fmt(e.unemployed), 'looking for work', 'unemployed')}
      ${tile(fmt(e.studying), 'at college', 'studying')}
      ${tile(fmt(e.poor), 'in poverty')}
      ${tile(fmt(e.homeless), 'without a home', 'homeless')}
      ${tile(fmt(e.hungry), 'going hungry', 'hungry')}
      ${tile(fmt(e.owners), 'homes owned outright', 'owners')}
      ${tile(fmt(e.mortgaged), 'homes with a mortgage', 'mortgaged')}
      ${tile(fmt(e.renters), 'homes rented', 'renters')}
      ${tile(usd(e.studentDebt), 'student debt', 'debt')}
      ${tile(fmt(e.debtors), 'with student loans', 'debt')}
      ${tile(usd(e.payroll), 'paid in wages a year', 'working')}
    </div>
    ${
      pl
        ? `<div class="tiles four">
      ${tile(`×${pl.foodPrice.toFixed(2)}`, 'food prices')}
      ${tile(`${Math.round(pl.foodSupply * 100)}%`, 'food grown and sold nearby', 'sector:1')}
      ${tile(`${Math.round(pl.healthCare * 100)}%`, 'health care', 'sector:7')}
      ${tile(usd(pl.rent), 'rent for a family home a month')}
    </div>`
        : ''
    }
    <div class="cols">
      <section><h3>Net worth</h3>${moneyBars(e.wealth.map((v, i) => ({ label: pcts[i], value: v, attrs: i === 0 ? g('poor') : i >= 4 ? g('rich') : '' })))}</section>
      <section><h3>Schooling, 25 and over</h3>${bars(e.edu.map((v, i) => ({ label: EDU_LABELS[i], value: v, attrs: g(`edu:${i}`) })), eduTotal)}</section>
    </div>
    <div class="cols">
      <section><h3>Most common jobs</h3>${moneyBars(e.jobs.map((j) => ({ label: `<a class="link">${esc(j.title)}</a>`, value: j.wage, extra: ` <small>${fmt(j.count)}</small>`, attrs: g(`job:${j.occ}`) })))}</section>
      <section><h3>Workers by sector</h3>${bars(sectors.map((x) => ({ label: `<a class="link">${esc(e.sectorNames[x.s])}</a>`, value: x.count, attrs: g(`sector:${x.s}`) })), e.working)}</section>
    </div>
    <div class="cols">
      ${ranked('Richest', e.richest, '')}
      ${ranked('Top earners', e.earners, ' a year')}
    </div>`;
}

function stageBar(stages: number[]) {
  const total = stages.reduce((x, y) => x + y, 0);
  if (!total) return '';
  const rgb = (i: number) => `rgb(${STAGE_COLORS[i][0]},${STAGE_COLORS[i][1]},${STAGE_COLORS[i][2]})`;
  return `<div class="agebar big">${stages.map((n, i) => (n ? `<i ${g(`stage:${i}`)} style="width:${(n / total) * 100}%;background:${rgb(i)}" title="${STAGE_NAMES[i]} ${num(n)}"></i>` : '')).join('')}</div>
    <div class="legend">${stages.map((n, i) => `<span ${g(`stage:${i}`)}><i style="background:${rgb(i)}"></i>${STAGE_NAMES[i]} ${fmt(n)}</span>`).join('')}</div>`;
}

function pyramid(p: number[]) {
  const max = Math.max(1, ...p);
  const rows: string[] = [];
  for (let b = 20; b >= 0; b--) {
    const m = p[b], f = p[21 + b];
    if (b > 18 && !m && !f) continue;
    rows.push(
      `<div class="m" ${g(`age:${b}:M`)}><div style="width:${(m / max) * 100}%" title="${num(m)}"></div></div><div class="age">${b * 5}${b === 20 ? '+' : ''}</div><div class="f" ${g(`age:${b}:F`)}><div style="width:${(f / max) * 100}%" title="${num(f)}"></div></div>`,
    );
  }
  return `<div class="pyramid">${rows.join('')}</div>`;
}

const genBars = (gens: { gen: number; count: number }[], total: number) =>
  bars(gens.map((x) => ({ label: x.gen === 1 ? 'Founders' : `Gen ${x.gen}`, value: x.count, attrs: g(`gen:${x.gen}`) })), total);

export function initWorld(a: WorldActions) {
  const panel = document.getElementById('world')!;
  const body = document.getElementById('world-body')!;
  const tabsEl = document.getElementById('world-tabs')!;
  const date = document.getElementById('world-date')!;
  const btn = document.getElementById('world-btn')!;
  let tab: Tab = (localStorage.getItem('ws.worldTab') as Tab) ?? 'Overview';
  if (!TABS.includes(tab)) tab = 'Overview';
  let chronFilter: 'all' | 'big' | 'fav' = 'all';
  let open = false;
  let poll = 0;
  /**
   * Refreshing: every 2 s, or less often when the answer is slow to work out (a country of
   * millions), so an open panel never holds the simulation back.
   */
  let asked = 0, cost = 0, waiting = false;
  const ask = () => {
    if (waiting && performance.now() - asked < 30000) return;
    waiting = true;
    asked = performance.now();
    if (place) a.requestPlace(place.kind, place.id, pq, plimit, psort, place.group ?? '');
    else a.request();
  };
  const answered = () => {
    waiting = false;
    cost = performance.now() - asked;
    clearTimeout(poll);
    if (open) poll = window.setTimeout(ask, Math.max(2000, cost * 10));
  };
  let last: WorldStatsMsg | null = null;
  let history: { year: number; pop: number }[] = [];
  /** The town or country being looked at, if any. */
  let place: PlaceRef | null = null;
  let pq = '', plimit = 300, psort = 'age';
  let lastPlace: PlaceStatsMsg | null = null;
  const placeTrail: PlaceRef[] = [];
  let townSeries = localStorage.getItem('ws.series.town') ?? 'pop';
  let worldSeries = localStorage.getItem('ws.series.world') ?? 'growth';
  const same = (p: PlaceStatsMsg) => !!place && p.kind === place.kind && p.id === place.id && (p.group ?? '') === (place.group ?? '');
  /** A clicked group, narrowed to the place or group on screen (one filter of each sort). */
  const compose = (key: string) => {
    const base = !place ? [] : place.kind === 'group' ? place.group!.split('|') : [`${place.kind}:${place.id}`];
    const k = key.split(':')[0];
    const past = ['dead', 'ever', 'born'];
    const keep = base.filter((x) => {
      const bk = x.split(':')[0];
      return bk !== k && bk !== 'all' && !((past.includes(k) || k === 'all') && past.includes(bk));
    });
    return [...keep, key].join('|');
  };

  tabsEl.innerHTML = TABS.map((t) => `<button data-tab="${t}">${t}</button>`).join('');
  const markTab = () => tabsEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  markTab();
  tabsEl.onclick = (e) => {
    const t = (e.target as HTMLElement).closest('[data-tab]') as HTMLElement | null;
    if (!t) return;
    tab = t.dataset.tab as Tab;
    localStorage.setItem('ws.worldTab', tab);
    if (place) {
      place = null;
      placeTrail.length = 0;
      body.innerHTML = '';
      refreshNow();
    }
    markTab();
    body.scrollTop = 0;
    if (last) render(last);
  };

  body.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-person], [data-group], [data-tabgo], [data-region], [data-chron], [data-town], [data-country], [data-surname], [data-act], [data-psort], [data-series], [data-building]') as HTMLElement | null;
    if (!t) return;
    if (t.dataset.person) a.selectPerson(+t.dataset.person);
    else if (t.dataset.building) a.selectBuilding(+t.dataset.building);
    else if (t.dataset.series) {
      const [scope, k] = t.dataset.series.split(':');
      if (scope === 'town') townSeries = k;
      else worldSeries = k;
      localStorage.setItem(`ws.series.${scope}`, k);
      if (place && lastPlace) renderPlace(lastPlace);
      else if (last) render(last);
    }
    else if (t.dataset.group) openPlace('group', 0, compose(t.dataset.group));
    else if (t.dataset.tabgo) {
      tab = t.dataset.tabgo as Tab;
      localStorage.setItem('ws.worldTab', tab);
      place = null;
      placeTrail.length = 0;
      markTab();
      if (last) render(last);
    } else if (t.dataset.town) openPlace('town', +t.dataset.town);
    else if (t.dataset.country) openPlace('country', +t.dataset.country);
    else if (t.dataset.surname) a.searchPeople(t.dataset.surname);
    else if (t.dataset.region) a.selectRegion(+t.dataset.region);
    else if (t.dataset.psort) {
      psort = t.dataset.psort;
      plimit = 300;
      body.querySelectorAll('[data-psort]').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.psort === psort));
      requestPlace();
    } else if (t.dataset.act === 'back') {
      placeTrail.pop();
      const prev = placeTrail.pop();
      if (prev) openPlace(prev.kind, prev.id, prev.group);
      else {
        place = null;
        body.innerHTML = '';
        markTab();
        refreshNow();
      }
    } else if (t.dataset.act === 'fly' && lastPlace?.pos) a.flyTo(lastPlace.pos);
    else if (t.dataset.act === 'inspect' && lastPlace) a.selectRegion(lastPlace.id);
    else if (t.dataset.act === 'more') {
      plimit += 500;
      requestPlace();
    } else if (t.dataset.chron) {
      chronFilter = t.dataset.chron as 'all' | 'big' | 'fav';
      if (last) render(last);
    }
  });
  body.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id !== 'place-q') return;
    clearTimeout(qTimer);
    qTimer = window.setTimeout(() => {
      pq = t.value.trim();
      plimit = 300;
      requestPlace();
    }, 220);
  });
  let qTimer = 0;

  function refreshNow() {
    waiting = false;
    clearTimeout(poll);
    ask();
  }
  function requestPlace() {
    if (!place) return;
    waiting = false;
    clearTimeout(poll);
    ask();
  }
  function openPlace(kind: PlaceKind, id: number, group?: string) {
    if (!open) set(true);
    place = kind === 'group' ? { kind, id: 0, group } : { kind, id };
    placeTrail.push(place);
    pq = '';
    plimit = 300;
    lastPlace = null;
    body.innerHTML = '<div class="dim" style="padding:20px">…</div>';
    body.scrollTop = 0;
    tabsEl.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
    requestPlace();
  }
  // Population chart: crosshair and value under the pointer.
  body.addEventListener('mousemove', (e) => {
    const c = (e.target as HTMLElement).closest('.popchart') as HTMLElement | null;
    body.querySelectorAll('.popchart').forEach((el) => {
      if (el === c) return;
      el.querySelector('.cross')?.setAttribute('visibility', 'hidden');
      el.querySelector('.dotm')?.setAttribute('visibility', 'hidden');
      (el.querySelector('.ctip') as HTMLElement).hidden = true;
    });
    const data = c ? charts.get(c.dataset.chart!) : undefined;
    if (!c || !data || data.xs.length < 2) return;
    const svg = c.querySelector('svg')!;
    const r = svg.getBoundingClientRect();
    const W = +c.dataset.w!, L = +c.dataset.l!, R = +c.dataset.r!;
    const vx = ((e.clientX - r.left) / r.width) * W;
    const x0 = +c.dataset.x0!, x1 = +c.dataset.x1!;
    const year = x0 + ((vx - L) / (W - L - R)) * (x1 - x0);
    let idx = 0;
    for (let i = 1; i < data.xs.length; i++) if (Math.abs(data.xs[i] - year) < Math.abs(data.xs[idx] - year)) idx = i;
    const X = L + ((data.xs[idx] - x0) / Math.max(1, x1 - x0)) * (W - L - R);
    const line = c.querySelector('.line') as SVGPolylineElement;
    const pts = line.getAttribute('points')!.split(' ');
    const yv = +pts[idx].split(',')[1];
    const cross = c.querySelector('.cross')!;
    cross.setAttribute('x1', String(X));
    cross.setAttribute('x2', String(X));
    cross.setAttribute('visibility', 'visible');
    const dot = c.querySelector('.dotm')!;
    dot.setAttribute('cx', String(X));
    dot.setAttribute('cy', String(yv));
    dot.setAttribute('visibility', 'visible');
    const tip = c.querySelector('.ctip') as HTMLElement;
    tip.hidden = false;
    tip.innerHTML = `<b>${valText(data.vs[idx], data.unit)}</b> <span class="dim">${esc(data.label)} · ${Math.round(data.xs[idx])}</span>`;
    const px = (X / W) * r.width;
    tip.style.left = `${Math.min(r.width - 150, Math.max(0, px - 60))}px`;
    tip.style.top = `${(yv / svg.viewBox.baseVal.height) * r.height - 34}px`;
  });
  body.addEventListener('mouseleave', () => {
    body.querySelectorAll('.popchart .ctip').forEach((t) => ((t as HTMLElement).hidden = true));
  });

  function overview(s: WorldStatsMsg) {
    const tile = (v: string, k: string, key = '') => `<div class="tile" ${key.startsWith('tab:') ? `data-tabgo="${key.slice(4)}"` : key ? g(key) : ''}><b>${v}</b><span>${k}</span></div>`;
    const yrs = s.years < 1 ? `${Math.round(s.years * 365)} days` : s.years < 10 ? s.years.toFixed(1) : num(s.years);
    return `<div class="tiles four">
        ${tile(fmt(s.living), 'alive now', 'all')}
        ${tile(fmt(s.ever), 'ever lived', 'ever')}
        ${tile(fmt(s.births), 'born', 'born')}
        ${tile(fmt(s.deaths), 'died', 'dead')}
        ${tile(yrs, s.years < 1 ? 'since it began' : 'years since it began', 'tab:Chronicle')}
        ${tile(String(s.maxGen), s.maxGen === 1 ? 'generation' : 'generations', `gen:${s.maxGen}`)}
        ${tile(num(s.nCountries), s.nCountries === 1 ? 'country' : 'countries', 'tab:Places')}
        ${tile(fmt(s.nTowns), s.nTowns === 1 ? 'town' : 'towns', 'tab:Places')}
        ${tile(fmt(s.households), 'households', 'all')}
        ${tile(s.avgHousehold ? s.avgHousehold.toFixed(1) : '—', 'per household', 'alone')}
        ${tile(fmt(s.couples), 'couples', 'couples')}
        ${tile(fmt(s.married), 'married', 'married')}
        ${tile(fmt(s.divorced), 'divorced', 'divorced')}
        ${tile(fmt(s.singles), 'single adults', 'singles')}
        ${tile(s.living ? s.avgAge.toFixed(1) : '—', 'average age', 'all')}
        ${tile(s.lifeExp ? s.lifeExp.toFixed(1) : '—', 'average age at death', 'dead')}
        ${tile(s.living ? `${Math.round(s.employment * 100)}%` : '—', 'adults working', 'working')}
        ${tile(fmt(s.unemployed), 'looking for work', 'unemployed')}
        ${tile(fmt(s.students), 'in school', 'school')}
        ${tile(fmt(s.retired), 'retired', 'retired')}
        ${tile(fmt(s.homeless), 'without a home', 'homeless')}
        ${tile(fmt(s.spawned), 'spawned by you', 'spawned')}
        ${tile(fmt(s.favorites), 'favorites', 'favs')}
        ${tile(fmt(s.alone), 'living alone', 'alone')}
      </div>
      <h3>Population</h3>${popChart(s.history)}
      <h3>Life stages</h3>${stageBar(s.stages)}
      <div class="cols">
        <section><h3>Living, by generation</h3>${genBars(s.gens, s.living)}</section>
        <section><h3>Ages ♂ / ♀</h3>${pyramid(s.pyramid)}</section>
      </div>`;
  }

  /** The world economy: the cycle, prices and shares, their history, who gets what. */
  function economy(s: WorldStatsMsg) {
    const m = s.market;
    const tile = (v: string, k: string, key = '') => `<div class="tile" ${key ? g(key) : ''}><b>${v}</b><span>${k}</span></div>`;
    const pc = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)}%`;
    const H = s.econHist;
    const hasS = (k: string) => !!H[k] && H[k].length > 0;
    if (!WORLD_SERIES.some(([k]) => k === worldSeries) || !hasS(worldSeries)) worldSeries = 'growth';
    const spec = WORLD_SERIES.find(([k]) => k === worldSeries)!;
    const life = s.lifeByIncome.some((v) => v > 0)
      ? bars(['Poorest fifth', 'Second', 'Middle', 'Fourth', 'Richest fifth'].map((label, i) => ({ label, value: s.lifeByIncome[i] })).filter((r) => r.value > 0))
      : '<div class="dim">—</div>';
    const dyn = s.dynasties.length
      ? `<div class="records">${s.dynasties
          .map((d) => `<div class="rec"><span class="rl"><a class="link" ${g(`surname:${enc(d.name)}`)}>${esc(d.name)}</a>${d.country ? ` <small class="dim">${esc(d.country)}</small>` : ''}</span><span class="rv">${usd(d.worth)} <small class="dim">· ${num(d.n)} alive</small></span><span class="rp">${chip(d.top)}</span></div>`)
          .join('')}</div>`
      : '<div class="dim">—</div>';
    return `<div class="tiles four">
        ${tile(`${esc(m.phase)}`, m.phaseYears > 1 ? `economy · ${m.phaseYears} years` : 'economy')}
        ${tile(pc(m.growth), 'growth last year')}
        ${tile(pc(m.inflation), 'inflation last year')}
        ${tile(`×${m.cpi.toFixed(2)}`, m.reforms ? `prices since the last reform` : 'prices since the start')}
        ${tile(fmt(Math.round(m.stock)), 'stock index')}
        ${tile(pc(m.stockRet), 'stocks last year')}
        ${tile(fmt(s.businesses), 'businesses', 'bizowners')}
        ${tile(fmt(s.landlords), 'landlords', 'landlords')}
        ${tile(fmt(s.prisoners), 'in prison', 'prison')}
        ${tile(fmt(m.reforms), m.reforms === 1 ? 'currency reform' : 'currency reforms')}
      </div>
      <h3>By year</h3>${seriesSeg('world', WORLD_SERIES, worldSeries, hasS)}
      ${hasS(worldSeries) ? lineChart(`w:${worldSeries}`, H.y, H[worldSeries], spec[2], spec[3]) : '<div class="dim">—</div>'}
      <div class="cols">
        <section><h3>Age at death, by income</h3>${life}</section>
        <section><h3>Biggest businesses</h3>${s.bigBusinesses.length ? s.bigBusinesses.map(bizRow).join('') : '<div class="dim">—</div>'}</section>
      </div>
      <h3>Richest families</h3>${dyn}
      ${econBlock(s.econ)}`;
  }

  function places(s: WorldStatsMsg) {
    return `<div class="cols">
        <section><h3>${num(s.nCountries)} ${s.nCountries === 1 ? 'country' : 'countries'}</h3>${bars(s.countries.map((c) => ({ label: `<a class="link">${esc(c.name)}</a>`, value: c.count, attrs: `data-country="${c.id}"` })), s.living)}</section>
        <section><h3>${num(s.nTowns)} ${s.nTowns === 1 ? 'town' : 'towns'}</h3>${bars(
          s.towns.map((t) => ({ label: `<a class="link">${esc(t.name)}</a>${t.country ? ` <small class="dim">${esc(t.country)}</small>` : ''}`, value: t.count, attrs: `data-town="${t.id}"` })),
        )}</section>
      </div>`;
  }

  function records(s: WorldStatsMsg) {
    if (!s.records.length) return '<div class="dim">—</div>';
    return `<div class="records">${s.records
      .map((r) => `<div class="rec"><span class="rl">${esc(r.label)}</span><span class="rv">${esc(r.value)}</span><span class="rp">${r.ref ? chip(r.ref) : ''}</span></div>`)
      .join('')}</div>`;
  }

  function names(s: WorldStatsMsg) {
    const list = (xs: { name: string; count: number }[]) => bars(xs.map((x) => ({ label: `<a class="link">${esc(x.name)}</a>`, value: x.count, attrs: g(`first:${enc(x.name)}`) })));
    return `<div class="cols">
        <section><h3>Biggest families</h3>${bars(s.surnames.map((x) => ({ label: `<a class="link">${esc(x.name)}</a>`, value: x.count, attrs: g(`surname:${enc(x.name)}`) })))}</section>
        <section><h3>Baby girls this year</h3>${list(s.girls)}<h3 style="margin-top:12px">Baby boys this year</h3>${list(s.boys)}</section>
      </div>`;
  }

  function chronicle(s: WorldStatsMsg) {
    const items = chronFilter === 'fav' ? s.chronicle.filter((c) => c.fav) : chronFilter === 'big' ? s.chronicle.filter((c) => c.big) : s.chronicle;
    const seg = (k: string, label: string) => `<button data-chron="${k}" class="${chronFilter === k ? 'on' : ''}">${label}</button>`;
    return `<div class="seg chron-seg">${seg('all', 'Everything')}${seg('big', 'Milestones')}${seg('fav', '♥ Favorites')}</div>
      <ol class="chron">${items.map((c) => `<li class="${c.fav ? 'fav' : ''} ${c.big ? 'big' : ''}"><span class="date">${esc(c.date)}</span><span>${parts(c.parts)}</span></li>`).join('') || '<li class="dim">—</li>'}</ol>`;
  }

  function favorites(s: WorldStatsMsg) {
    const f = s.favs;
    if (!f.alive && !f.dead) return '<div class="dim" style="padding:12px 2px">No favorites yet. Tap ♡ on anyone to follow their life here.</div>';
    const tile = (v: string, k: string, key = 'favs') => `<div class="tile" ${g(key)}><b>${v}</b><span>${k}</span></div>`;
    const rows = f.list
      .map((e) => `<div class="frow ${e.alive ? '' : 'gone'}">${chip(e)}<span class="dim">${esc(e.alive ? e.doing : e.note ?? '')}</span><span class="dim">${esc(e.where)}</span></div>`)
      .join('');
    return `<div class="tiles four">
        ${tile(fmt(f.alive), 'favorites alive')}
        ${tile(fmt(f.dead), 'remembered')}
        ${tile(f.alive ? f.avgAge.toFixed(1) : '—', 'average age')}
        ${tile(fmt(f.couples), 'with a partner')}
        ${tile(fmt(f.kids), 'children')}
        ${tile(f.livingDescendants === f.descendants ? fmt(f.descendants) : `${fmt(f.livingDescendants)}<small>/${fmt(f.descendants)}</small>`, 'descendants alive')}
        ${tile(fmt(f.towns.length), f.towns.length === 1 ? 'town' : 'towns')}
        ${tile(fmt(f.countries), f.countries === 1 ? 'country' : 'countries')}
      </div>
      <div class="cols">
        <section><h3>Where they live</h3>${bars(f.towns.map((t) => ({ label: `<a class="link">${esc(t.name)}</a>${t.country ? ` <small class="dim">${esc(t.country)}</small>` : ''}`, value: t.count, attrs: `data-town="${t.id}"` })))}</section>
        <section><h3>Their news</h3><ol class="chron">${f.news.map((c) => `<li><span class="date">${esc(c.date)}</span><span>${parts(c.parts)}</span></li>`).join('') || '<li class="dim">—</li>'}</ol></section>
      </div>
      <h3>Everyone</h3><div class="flist">${rows}</div>`;
  }

  function render(s: WorldStatsMsg) {
    last = s;
    if (place) return;
    history = s.history;
    date.textContent = s.date.replace(/,.*$/, '');
    const keep = body.scrollTop;
    body.innerHTML =
      tab === 'Overview' ? overview(s) : tab === 'Economy' ? economy(s) : tab === 'Places' ? places(s) : tab === 'Favorites' ? favorites(s) : tab === 'Records' ? records(s) : tab === 'Names' ? names(s) : chronicle(s);
    body.scrollTop = keep;
  }

  /** The full view of a town or country. The search box stays put while the rest refreshes. */
  function renderPlace(p: PlaceStatsMsg) {
    if (!same(p)) return;
    lastPlace = p;
    history = p.history.length > 800 ? thin(p.history) : p.history;
    date.textContent = p.date.replace(/,.*$/, '');
    if (!body.querySelector('#place-content')) {
      body.innerHTML = `<div class="place-head">
          <button data-act="back" title="Back">←</button>
          <div class="ph-title"><h2 id="place-name"></h2><div id="place-sub" class="dim"></div></div>
          <div class="ph-btns">${p.pos ? '<button data-act="fly">Show on map</button>' : ''}${p.kind === 'town' ? '<button data-act="inspect">Inspect</button>' : ''}</div>
        </div>
        <div id="place-content"></div>
        <h3>People <span id="place-count" class="dim"></span></h3>
        <div class="place-ctl"><input id="place-q" placeholder="Search names" autocomplete="off" spellcheck="false" />
          <div class="seg">${[['age', 'Oldest'], ['young', 'Youngest'], ['name', 'Name'], ['newest', 'Newest'], ['pay', 'Top pay'], ['rich', 'Richest']].map(([k, l]) => `<button data-psort="${k}" class="${psort === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        </div>
        <div id="place-people"></div>`;
    }
    const keep = body.scrollTop;
    body.querySelector('#place-name')!.textContent = p.name;
    body.querySelector('#place-sub')!.innerHTML =
      p.kind === 'town'
        ? `Town${p.country ? ` in ${p.state ? `${esc(p.state)}, ` : ''}<a class="link" data-country="${p.countryId}">${esc(p.country)}</a>` : ''}${p.regions > 1 ? ` · ${p.regions} areas` : ''}`
        : p.kind === 'country'
          ? `Country · ${num(p.towns.length)} ${p.towns.length === 1 ? 'town' : 'towns'} with people`
          : p.mode === 'registry'
            ? `${num(p.living)} people · ${num(p.alive ?? 0)} living · ${num(p.dead ?? 0)} died`
            : `${num(p.living)} ${p.living === 1 ? 'person' : 'people'} · ${num(p.towns.length)} ${p.towns.length === 1 ? 'town' : 'towns'}`;
    body.querySelector('#place-content')!.innerHTML = placeBody(p);
    body.querySelector('#place-count')!.textContent = `${num(p.peopleTotal)}${pq ? ' found' : ''}`;
    body.querySelector('#place-people')!.innerHTML =
      p.people
        .map((x) => {
          const right = psort === 'pay' && x.wage ? `${usd(x.wage)} a year` : psort === 'rich' && x.worth != null ? usd(x.worth) : x.years < 0 ? '' : x.years ? `${x.years} yr${x.years === 1 ? '' : 's'} here` : 'new';
          return `<div class="pprow">${chip(x)}<span class="dim">${esc(x.role)}${x.job ? ` · ${esc(x.job)}` : ''}</span><span class="dim">${right}</span></div>`;
        })
        .join('') + (p.peopleTotal > p.people.length ? `<button class="more" data-act="more">Show more (${num(p.peopleTotal - p.people.length)} left)</button>` : '');
    body.scrollTop = keep;
  }

  /** A town's chart: population, or any of its yearly figures. */
  function townChart(p: PlaceStatsMsg) {
    const H: Series | undefined = p.hist;
    const hasS = (k: string) => k === 'pop' || (!!H && !!H[k] && H[k].length > 1 && (k !== 'price' || H[k].some((v) => v > 0)));
    if (!hasS(townSeries)) townSeries = 'pop';
    const spec = TOWN_SERIES.find(([k]) => k === townSeries)!;
    const chart = townSeries === 'pop' ? popChart(history) : lineChart(`t:${townSeries}`, H!.y, H![townSeries], spec[2], spec[3]);
    return `<h3>By year</h3>${H && H.y.length > 1 ? seriesSeg('town', TOWN_SERIES, townSeries, hasS) : ''}${chart}`;
  }

  function placeBody(p: PlaceStatsMsg) {
    const tile = (v: string, k: string, key = '') => `<div class="tile" ${key ? g(key) : ''}><b>${v}</b><span>${k}</span></div>`;
    const yr = (y: PlaceStatsMsg['year']) => `<td>${num(y.births)}</td><td>${num(y.deaths)}</td><td>${num(y.inMig)}</td><td>${num(y.outMig)}</td>`;
    const where = (xs: { name: string; count: number; id: number }[]) =>
      bars(xs.map((x) => ({ label: `<a class="link">${esc(x.name)}</a>`, value: x.count, attrs: p.kind === 'town' ? `data-town="${x.id}"` : `data-country="${x.id}"` })));
    const townBars = (xs: PlaceStatsMsg['towns']) =>
      bars(xs.map((t) => ({ label: `<a class="link">${esc(t.name)}</a>${t.country ? ` <small class="dim">${esc(t.country)}</small>` : ''}`, value: t.count, attrs: `data-town="${t.id}"` })), p.living);
    const countryBars = (xs: { name: string; count: number; id: number }[]) =>
      bars(xs.map((c) => ({ label: `<a class="link">${esc(c.name)}</a>`, value: c.count, attrs: `data-country="${c.id}"` })), p.living);
    const fams = p.families
      .filter((f) => f.size > 1)
      .slice(0, 60)
      .map((f) => `<div class="famrow"><b>${f.size}</b>${chip(f.lead)}<span class="fm">${f.members.map((m) => chip(m)).join('')}${f.size - 1 > f.members.length ? ` <small class="dim">+${f.size - 1 - f.members.length}</small>` : ''}</span></div>`)
      .join('');
    const surnames = bars(p.surnames.map((x) => ({ label: `<a class="link">${esc(x.name)}</a>`, value: x.count, attrs: g(`surname:${enc(x.name)}`) })), p.living);
    const favs = p.favorites.length ? `<h3>♥ Favorites</h3><div class="chips-wrap">${p.favorites.map((r) => chip(r)).join('')}</div>` : '';
    const recs = p.records.length
      ? `<h3>Notable people</h3><div class="records">${p.records.map((r) => `<div class="rec"><span class="rl">${esc(r.label)}</span><span class="rv">${esc(r.value)}</span><span class="rp">${r.ref ? chip(r.ref) : ''}</span></div>`).join('')}</div>`
      : '';
    const gensAges = `<div class="cols">
        <section><h3>${p.mode === 'registry' ? 'By generation' : 'Living, by generation'}</h3>${genBars(p.gens, p.living)}</section>
        <section><h3>${p.mode === 'registry' ? 'Ages (at death for the dead)' : 'Ages'} ♂ / ♀</h3>${pyramid(p.pyramid)}</section>
      </div>`;
    const spread = (label: string) =>
      p.towns.length
        ? `<div class="cols">
            <section><h3>${label}</h3>${townBars(p.towns.slice(0, 40))}${p.towns.length > 40 ? `<div class="dim">+${num(p.towns.length - 40)} more towns</div>` : ''}</section>
            <section><h3>Countries</h3>${countryBars(p.countries ?? [])}</section>
          </div>`
        : '';

    if (p.mode === 'registry') {
      const deadOnly = !p.alive;
      return `<div class="tiles four">
          ${tile(fmt(p.living), 'people')}
          ${tile(fmt(p.alive ?? 0), 'living', 'all')}
          ${tile(fmt(p.dead ?? 0), 'died', 'dead')}
          ${tile(p.living ? p.avgAge.toFixed(1) : '—', deadOnly ? 'average age at death' : 'average age (at death for the dead)')}
          ${tile(fmt(p.spawned), 'spawned by you', 'spawned')}
          ${tile(String(p.gens.length), p.gens.length === 1 ? 'generation' : 'generations')}
          ${tile(fmt(p.towns.length), p.towns.length === 1 ? 'town' : 'towns')}
          ${tile(fmt(p.countries?.length ?? 0), (p.countries?.length ?? 0) === 1 ? 'country' : 'countries')}
        </div>
        ${recs}
        ${gensAges}
        ${spread(deadOnly ? 'Where they died' : 'Where they are (or died)')}
        ${favs}
        <h3>Family names</h3>${surnames}`;
    }

    const isGroup = p.kind === 'group';
    return `<div class="tiles four">
        ${tile(fmt(p.living), 'people', 'all')}
        ${tile(fmt(p.households), 'households', 'all')}
        ${tile(p.avgHousehold ? p.avgHousehold.toFixed(1) : '—', 'per household')}
        ${tile(fmt(p.alone), 'living alone', 'alone')}
        ${tile(p.living ? p.avgAge.toFixed(1) : '—', 'average age')}
        ${tile(p.living ? `${Math.round(p.employment * 100)}%` : '—', 'adults working', 'working')}
        ${tile(fmt(p.unemployed), 'looking for work', 'unemployed')}
        ${tile(fmt(p.students), 'in school', 'school')}
        ${tile(fmt(p.retired), 'retired', 'retired')}
        ${tile(fmt(p.couples), 'couples', 'couples')}
        ${tile(fmt(p.singles), 'single adults', 'singles')}
        ${isGroup ? tile(fmt(p.towns.length), p.towns.length === 1 ? 'town' : 'towns') : tile(fmt(p.bornHere), 'born here')}
        ${isGroup ? '' : tile(p.homes.cap ? `${fmt(p.homes.used)}<small>/${fmt(p.homes.cap)}</small>` : fmt(p.homes.used), 'homes lived in')}
        ${isGroup ? '' : tile(p.jobs.cap ? `${fmt(p.jobs.used)}<small>/${fmt(p.jobs.cap)}</small>` : fmt(p.jobs.used), 'jobs filled')}
        ${tile(fmt(p.homeless), 'without a home', 'homeless')}
        ${tile(fmt(p.spawned), 'spawned by you', 'spawned')}
      </div>
      ${
        isGroup
          ? ''
          : `<table class="ytable"><tr><th></th><th>Born</th><th>Died</th><th>Moved in</th><th>Moved out</th></tr>
        <tr><th>This year</th>${yr(p.year)}</tr><tr><th>Last year</th>${yr(p.lastYear)}</tr></table>
      ${townChart(p)}`
      }
      ${p.gov ? `<h3>Town hall</h3>${govBlock(p.gov)}` : ''}
      ${p.rules?.length ? `<h3>Laws</h3><div class="chips">${p.rules.map((r) => `<span class="trait">${esc(r)}</span>`).join('')}</div>` : ''}
      ${recs}
      ${p.businesses?.length ? `<h3>Businesses <span class="dim">${num(p.nBusinesses ?? p.businesses.length)}</span></h3><div class="blist">${p.businesses.map(bizRow).join('')}</div>` : ''}
      ${p.econ?.adults ? `<h3>Money &amp; work</h3>${econBlock(p.econ, true)}` : ''}
      <h3>Life stages</h3>${stageBar(p.stages)}
      ${gensAges}
      ${isGroup ? spread('Where they live') : ''}
      ${p.kind === 'country' ? `<h3>Towns</h3>${townBars(p.towns)}` : ''}
      ${
        isGroup
          ? ''
          : `<div class="cols">
        <section><h3>Came from</h3>${where(p.cameFrom)}</section>
        <section><h3>Left for</h3>${where(p.leftFor)}</section>
      </div>`
      }
      ${favs}
      <div class="cols">
        <section><h3>Family names</h3>${surnames}</section>
        <section><h3>Households</h3><div class="fams">${fams || '<div class="dim">—</div>'}</div></section>
      </div>`;
  }

  function set(v: boolean) {
    open = v;
    panel.classList.toggle('hidden', !v);
    btn.classList.toggle('on', v);
    document.body.classList.toggle('worlding', v);
    clearTimeout(poll);
    waiting = false;
    if (!v) {
      place = null;
      placeTrail.length = 0;
      body.innerHTML = '';
      markTab();
    }
    if (v && !place) {
      ask();
    }
  }
  btn.onclick = () => set(!open);
  document.getElementById('world-close')!.onclick = () => set(false);
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'w') set(!open);
  });

  return {
    update(s: WorldStatsMsg) {
      if (!open) return;
      // Long histories are thinned to what the chart can show.
      if (s.history.length > 800) s = { ...s, history: thin(s.history) };
      if (!place) answered();
      render(s);
    },
    place(p: PlaceStatsMsg) {
      if (!open) return;
      if (same(p)) answered();
      renderPlace(p);
    },
    openPlace,
    get isOpen() {
      return open;
    },
    close: () => set(false),
  };
}
