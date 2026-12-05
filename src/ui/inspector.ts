/**
 * The right-hand inspector: a person (with a clickable family tree), a region (population,
 * capacity, age pyramid, growth, migration) or a building (roles, capacity, residents).
 */
import { KIND_NAMES } from '../shared/types';
import type { BuildingInfo, PersonInfo, PersonRef, RegionInfo } from '../shared/messages';
import { KIND_COLORS, fmt } from '../render/layers';

export type Selection =
  | { kind: 'person'; id: number }
  | { kind: 'region'; id: number }
  | { kind: 'building'; id: number }
  | null;

export interface InspectorActions {
  selectPerson(id: number): void;
  selectRegion(id: number): void;
  selectBuilding(id: number): void;
  follow(id: number | null): void;
  pin(id: number, pinned: boolean): void;
  flyTo(pos: [number, number], zoom?: number): void;
  close(): void;
  /** Correct a building's type; 255 removes it. Remembered for later loads. */
  setKind(id: number, kind: number): void;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STATE_TEXT: Record<string, string> = {
  AT_HOME: 'At home', COMMUTING: 'Travelling', AT_WORK: 'At work', AT_SCHOOL: 'At school',
  AT_LEISURE: 'Out (leisure)', SLEEPING: 'Asleep', MIGRATING: 'Migrating', DEAD: 'Dead',
};
const STAGE_TEXT: Record<string, string> = { INFANT: 'Infant', CHILD: 'Child', STUDENT: 'Student', ADULT: 'Adult', RETIRED: 'Retired' };

export function sparkline(values: number[], w = 280, h = 46): string {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 6)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <polyline points="0,${h} ${pts.join(' ')} ${w},${h}" fill="rgba(80,225,255,0.12)" stroke="none"/>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#50e1ff" stroke-width="1.6"/>
    <text x="${w - 2}" y="10" text-anchor="end" fill="#8d9bb3" font-size="9">${fmt(max)}</text></svg>`;
}

export function initInspector(a: InspectorActions) {
  const dock = document.getElementById('inspector')!;
  const el = document.getElementById('inspector-body')!;
  let followed: number | null = null;

  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-action], [data-person], [data-building], [data-region]') as HTMLElement | null;
    if (!t) return;
    if (t.dataset.person) a.selectPerson(+t.dataset.person);
    else if (t.dataset.building) a.selectBuilding(+t.dataset.building);
    else if (t.dataset.region) a.selectRegion(+t.dataset.region);
    else if (t.dataset.action === 'close') a.close();
    else if (t.dataset.action === 'follow') {
      const id = +t.dataset.id!;
      followed = followed === id ? null : id;
      a.follow(followed);
      t.textContent = followed === id ? 'Stop following' : 'Follow';
      t.classList.toggle('on', followed === id);
    } else if (t.dataset.action === 'pin') a.pin(+t.dataset.id!, t.dataset.pinned !== '1');
    else if (t.dataset.action === 'fly') a.flyTo(JSON.parse(t.dataset.pos!), t.dataset.zoom ? +t.dataset.zoom : undefined);
  });
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.kind) a.setKind(+t.dataset.kind, +t.value);
  });

  const chip = (r: PersonRef) =>
    `<span class="person-chip ${r.alive ? '' : 'gone'}" data-person="${r.id}" title="${esc(r.note ?? '')}">${esc(r.name)}${r.age != null ? ` <small>${r.age}</small>` : ''}${r.alive ? '' : ' †'}</span>`;
  const gen = (label: string, list: PersonRef[]) => (list.length ? `<div class="gen"><b>${label}</b>${list.map(chip).join('')}</div>` : '');
  const bLink = (b?: { id: number; label: string }) => (b ? `<a class="link" data-building="${b.id}">${esc(b.label)}</a>` : '—');

  function person(p: PersonInfo) {
    const head = `<div class="insp-head"><div><h2>${esc(p.name)} ${p.sex === 'F' ? '♀' : '♂'}</h2>
      <div class="sub">${p.alive ? `${p.age} years · ${STAGE_TEXT[p.stage!] ?? ''}` : `Died aged ${p.age}, ${esc(p.died)}`}</div></div>
      <button class="close" data-action="close">×</button></div>`;
    const life = p.alive
      ? `<dl class="kv">
          <dt>Doing</dt><dd>${STATE_TEXT[p.state!] ?? p.state}${p.destination ? ` → ${esc(p.destination)}` : ''}${p.eta ? ` <span class="dead">(${p.eta})</span>` : ''}</dd>
          <dt>Born</dt><dd>${esc(p.born)}</dd>
          <dt>Lives in</dt><dd>${p.region ? `<a class="link" data-region="${p.region.id}">${esc(p.region.label)}</a>` : '—'}</dd>
          <dt>Home</dt><dd>${p.home ? bLink(p.home) : '<span style="color:var(--warn)">homeless</span>'}</dd>
          <dt>Work</dt><dd>${p.stage === 'ADULT' ? (p.work ? bLink(p.work) : '<span style="color:var(--warn)">unemployed</span>') : p.stage === 'RETIRED' ? 'retired' : '—'}</dd>
          <dt>School</dt><dd>${p.school ? bLink(p.school) : '—'}</dd>
        </dl>
        <div class="btns">
          <button data-action="follow" data-id="${p.id}" class="${followed === p.id ? 'on' : ''}">${followed === p.id ? 'Stop following' : 'Follow'}</button>
          ${p.pos ? `<button data-action="fly" data-pos="${JSON.stringify(p.pos)}" data-zoom="17">Find</button>` : ''}
        </div>`
      : `<dl class="kv"><dt>Born</dt><dd>${esc(p.born)}</dd><dt>Died</dt><dd>${esc(p.died)}</dd></dl>`;
    const self = `<div class="gen"><b>${p.alive ? 'Self' : 'Self'}</b><span class="person-chip self">${esc(p.name)}</span>${p.partner ? ` ⚭ ${chip(p.partner)}` : ''}</div>`;
    const tree = `<h3 style="margin-top:12px">Family</h3><div class="tree">
      ${gen('Grandparents', p.grandparents)}${gen('Parents', p.parents)}${self}${gen('Siblings', p.siblings)}${gen('Children', p.children)}
      ${p.household.length ? `<div class="gen"><b>Lives with</b>${p.household.map(chip).join('')}</div>` : ''}
    </div>`;
    el.innerHTML = head + life + tree;
  }

  function region(r: RegionInfo) {
    const max = Math.max(1, ...r.pyramid);
    const rows: string[] = [];
    for (let b = 20; b >= 0; b--) {
      const m = r.pyramid[b], f = r.pyramid[21 + b];
      if (b > 18 && !m && !f) continue;
      rows.push(`<div class="m"><div style="width:${(m / max) * 100}%"></div></div><div class="age">${b * 5}${b === 20 ? '+' : ''}</div><div class="f"><div style="width:${(f / max) * 100}%"></div></div>`);
    }
    const homesPct = r.homeCap ? Math.min(100, (r.occHomes / r.homeCap) * 100) : 0;
    const flows = (list: { label: string; count: number }[]) => list.map((f) => `${esc(f.label)} <b>${f.count}</b>`).join(', ') || '—';
    const stateText = r.loading ? 'Loading' : r.state === 'ACTIVE' ? 'Active' : r.state === 'AGGREGATE' ? 'Aggregate' : 'Unloaded';
    el.innerHTML = `<div class="insp-head"><div><h2>${esc(r.label)}</h2><div class="sub">${stateText}</div></div><button class="close" data-action="close">×</button></div>
      <dl class="kv">
        <dt>Population</dt><dd><b>${fmt(r.pop)}</b> in ${fmt(r.households)} households</dd>
        <dt>Homes</dt><dd>${fmt(r.occHomes)} / ${fmt(r.homeCap)} ${r.capKnown ? '' : '<span class="dead">(estimated)</span>'}<div class="bar"><div style="width:${homesPct}%"></div></div></dd>
        <dt>Jobs</dt><dd>${r.state === 'ACTIVE' ? `${fmt(r.occJobs)} / ` : ''}${fmt(r.jobCap)}</dd>
        <dt>School seats</dt><dd>${fmt(r.schoolCap)}</dd>
        <dt>This year</dt><dd>+${r.stats.births} born, −${r.stats.deaths} died, +${r.stats.inMig} in, −${r.stats.outMig} out</dd>
        <dt>Last year</dt><dd>+${r.lastYear.births} born, −${r.lastYear.deaths} died, +${r.lastYear.inMig} in, −${r.lastYear.outMig} out</dd>
        <dt>Came from</dt><dd class="flows-list">${flows(r.inflows)}</dd>
        <dt>Left for</dt><dd class="flows-list">${flows(r.outflows)}</dd>
      </dl>
      <div class="btns">
        <button data-action="pin" data-id="${r.id}" data-pinned="${r.pinned ? 1 : 0}" class="${r.pinned ? 'on' : ''}">${r.pinned ? 'Unpin' : 'Pin'}</button>
        <button data-action="fly" data-pos="${JSON.stringify([(r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2])}" data-zoom="14.5">Zoom in</button>
      </div>
      ${r.history.length > 1 ? `<h3 style="margin-top:12px">Population by year</h3>${sparkline(r.history)}` : ''}
      ${r.pop ? `<h3 style="margin-top:12px">Ages ♂ / ♀</h3><div class="pyramid">${rows.join('')}</div>` : ''}`;
  }

  function building(b: BuildingInfo) {
    const c = KIND_COLORS[b.kind];
    const cap = (used: number, total: number) => `${used} / ${total}<div class="bar"><div style="width:${total ? Math.min(100, (used / total) * 100) : 0}%"></div></div>`;
    el.innerHTML = `<div class="insp-head"><div><h2>${esc(b.name ?? KIND_NAMES[b.kind])}</h2>
      <div class="sub"><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:rgba(${c[0]},${c[1]},${c[2]},1)"></i> ${b.roles.join(' · ') || 'Unused'} · ${fmt(b.area)} m²</div></div>
      <button class="close" data-action="close">×</button></div>
      <dl class="kv">
        ${b.homeCap ? `<dt>Households</dt><dd>${cap(b.households, b.homeCap)}${b.reserved ? ` <span class="dead">${b.reserved} on the way</span>` : ''}</dd>` : ''}
        ${b.jobCap ? `<dt>Workers</dt><dd>${cap(b.workers, b.jobCap)}</dd>` : ''}
        ${b.schoolCap ? `<dt>Pupils</dt><dd>${cap(b.students, b.schoolCap)}</dd>` : ''}
        <dt>Type</dt><dd><select data-kind="${b.id}">${KIND_NAMES.map((n, k) => `<option value="${k}"${k === b.kind ? ' selected' : ''}>${n}</option>`).join('')}<option value="255">Remove</option></select></dd>
        <dt>Region</dt><dd>${esc(b.region)}</dd>
        <dt>Source</dt><dd>${b.id > 0 ? `<a class="link" href="https://www.openstreetmap.org/way/${b.id}" target="_blank" rel="noreferrer">OSM way ${b.id}</a>` : b.id < -(2 ** 52 + 2 ** 21) ? 'Address register' : 'Overture footprint'}</dd>
      </dl>
      ${b.residents.length ? `<h3>Residents</h3><div class="tree"><div class="gen">${b.residents.map(chip).join('')}</div></div>` : ''}`;
  }

  return {
    show(info: PersonInfo | RegionInfo | BuildingInfo) {
      dock.classList.remove('hidden');
      if (info.type === 'personInfo') person(info);
      else if (info.type === 'regionInfo') region(info);
      else building(info);
    },
    missing(text: string) {
      dock.classList.remove('hidden');
      el.innerHTML = `<div class="insp-head"><div><h2>Gone</h2><div class="sub">${esc(text)}</div></div><button class="close" data-action="close">×</button></div>`;
    },
    hide() {
      dock.classList.add('hidden');
    },
    setFollowed(id: number | null) {
      followed = id;
    },
  };
}
