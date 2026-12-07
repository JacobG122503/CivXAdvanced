/**
 * The right-hand inspector: a person (what they're doing, what's next, their day, family and life
 * story), a region (population, capacity, age pyramid, growth, migration) or a building.
 */
import { KIND_NAMES } from '../shared/types';
import type { BizInfo, BuildingInfo, PersonInfo, PersonRef, RegionInfo } from '../shared/messages';
import { KIND_COLORS, fmt } from '../render/layers';
import { chip, dayBar, esc, inMinutes, parts, stateColor, usd } from './people';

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
  /** Follow someone and fly to where they are. */
  find(id: number, pos: [number, number] | null): void;
  favorite(id: number, on: boolean): void;
  tree(id: number): void;
  /** The debug menu for a person, building or town (a region). */
  debug(target: 'person' | 'building' | 'town', id: number): void;
  /** The full view of a region's town. */
  place(regionId: number): void;
  pin(id: number, pinned: boolean): void;
  flyTo(pos: [number, number], zoom?: number): void;
  close(): void;
  /** Correct a building's type; 255 removes it. Remembered for later loads. */
  setKind(id: number, kind: number): void;
}

const STAGE_TEXT: Record<string, string> = { INFANT: 'Baby', CHILD: 'Child', STUDENT: 'Student', ADULT: 'Adult', RETIRED: 'Retired' };

export function sparkline(values: number[], w = 280, h = 46): string {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 6)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <polyline points="0,${h} ${pts.join(' ')} ${w},${h}" fill="rgba(80,225,255,0.12)" stroke="none"/>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#50e1ff" stroke-width="1.6"/>
    <text x="${w - 2}" y="10" text-anchor="end" fill="#8d9bb3" font-size="9">${fmt(max)}</text></svg>`;
}

const yearOf = (date: string) => date.slice(date.lastIndexOf(' ') + 1);

export function initInspector(a: InspectorActions) {
  const dock = document.getElementById('inspector')!;
  const el = document.getElementById('inspector-body')!;
  let followed: number | null = null;
  let shown: PersonInfo | null = null;
  /** Which person sections are folded away, remembered. */
  const folded = new Set<string>(JSON.parse(localStorage.getItem('ws.folded') ?? '[]'));

  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-action], [data-person], [data-building], [data-region]') as HTMLElement | null;
    if (!t) return;
    if (t.dataset.person) a.selectPerson(+t.dataset.person);
    else if (t.dataset.building) {
      if (+t.dataset.building) a.selectBuilding(+t.dataset.building);
    } else if (t.dataset.region) a.selectRegion(+t.dataset.region);
    else if (t.dataset.action === 'close') a.close();
    else if (t.dataset.action === 'follow') {
      const id = +t.dataset.id!;
      followed = followed === id ? null : id;
      a.follow(followed);
      t.textContent = followed === id ? 'Unfollow' : 'Follow';
      t.classList.toggle('on', followed === id);
    } else if (t.dataset.action === 'find') {
      followed = +t.dataset.id!;
      a.find(followed, shown?.id === followed ? shown.pos : null);
      el.querySelector('[data-action="follow"]')?.classList.add('on');
    } else if (t.dataset.action === 'fav') {
      const on = t.dataset.on !== '1';
      a.favorite(+t.dataset.id!, on);
      t.dataset.on = on ? '1' : '0';
      t.classList.toggle('on', on);
      t.textContent = on ? '♥' : '♡';
    } else if (t.dataset.action === 'tree') a.tree(+t.dataset.id!);
    else if (t.dataset.action === 'place') a.place(+t.dataset.id!);
    else if (t.dataset.action === 'debug') a.debug(t.dataset.target as 'person', +t.dataset.id!);
    else if (t.dataset.action === 'fold') {
      const k = t.dataset.key!;
      if (folded.has(k)) folded.delete(k);
      else folded.add(k);
      localStorage.setItem('ws.folded', JSON.stringify([...folded]));
      t.parentElement!.classList.toggle('folded', folded.has(k));
    } else if (t.dataset.action === 'pin') a.pin(+t.dataset.id!, t.dataset.pinned !== '1');
    else if (t.dataset.action === 'fly') a.flyTo(JSON.parse(t.dataset.pos!), t.dataset.zoom ? +t.dataset.zoom : undefined);
  });
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.kind) a.setKind(+t.dataset.kind, +t.value);
  });

  const bLink = (b?: { id: number; label: string }) => (b ? (b.id ? `<a class="link" data-building="${b.id}">${esc(b.label)}</a>` : esc(b.label)) : '—');
  const chips = (list: PersonRef[]) => list.map((r) => chip(r)).join('');
  const gen = (label: string, list: PersonRef[]) => (list.length ? `<div class="gen"><b>${label}</b><div>${chips(list)}</div></div>` : '');
  const section = (key: string, title: string, body: string) =>
    body ? `<section class="fold ${folded.has(key) ? 'folded' : ''}"><h3 data-action="fold" data-key="${key}">${title}</h3><div class="fold-body">${body}</div></section>` : '';
  const tile = (v: string | number, k: string) => `<div class="tile"><b>${typeof v === 'number' ? fmt(v) : v}</b><span>${k}</span></div>`;

  function person(p: PersonInfo) {
    shown = p;
    const keepScroll = el.dataset.id === String(p.id) ? el.scrollTop : 0;
    el.dataset.id = String(p.id);
    const sub = p.alive
      ? `${p.age} ${p.age === 1 ? 'year' : 'years'} · ${STAGE_TEXT[p.stage!] ?? ''} · Gen ${p.gen}`
      : `${yearOf(p.born)}–${yearOf(p.died!)} · aged ${p.age} · Gen ${p.gen}`;
    const nee = p.birthName ? `<div class="sub">born ${esc(p.birthName)}</div>` : '';
    const head = `<div class="insp-head person-head ${p.sex === 'F' ? 'f' : 'm'}">
        <div><h2>${p.spawned ? '<i class="star" title="Spawned">★</i>' : ''}${esc(p.name)} <span class="sex">${p.sex === 'F' ? '♀' : '♂'}</span></h2><div class="sub">${sub}</div>${nee}</div>
        <div class="head-btns"><button class="fav ${p.favorite ? 'on' : ''}" data-action="fav" data-id="${p.id}" data-on="${p.favorite ? 1 : 0}" title="Favorite">${p.favorite ? '♥' : '♡'}</button><button class="close" data-action="close">×</button></div>
      </div>`;

    let now = '';
    if (p.alive) {
      const moving = p.state === 'MIGRATING';
      const dot = `<i class="dot" style="background:${stateColor(p.state ?? 'AT_HOME')}"></i>`;
      const doing = `<div class="doing">${dot}<span>${esc(p.doing ?? '')}</span></div>`;
      const travel = p.destination ? `<div class="next"><span class="dim">${moving ? 'To' : 'Heading to'}</span> ${esc(p.destination)}${p.eta ? ` <span class="dim">· ${esc(p.eta)}</span>` : ''}</div>` : '';
      const next = p.next ? `<div class="next"><span class="dim">Next</span> ${esc(p.next.text)} <span class="dim">· ${esc(p.next.at)} · in ${inMinutes(p.next.inMin)}</span></div>` : '';
      now = `<div class="now">${doing}${travel}${next}${p.day && p.nowMin != null ? dayBar(p.day, p.nowMin) : ''}</div>`;
    }
    const btns = `<div class="btns">
        ${p.alive ? `<button data-action="find" data-id="${p.id}">Find</button><button data-action="follow" data-id="${p.id}" class="${followed === p.id ? 'on' : ''}">${followed === p.id ? 'Unfollow' : 'Follow'}</button>` : ''}
        <button data-action="tree" data-id="${p.id}">Family tree</button>
        <button class="dbg" data-action="debug" data-target="person" data-id="${p.id}">Debug</button>
      </div>`;

    const today = p.birthdayIn != null && p.birthdayIn >= 365 && p.ageDays > 0;
    const birthday = p.birthdayIn == null ? '' : today ? 'Today' : `in ${p.birthdayIn} ${p.birthdayIn === 1 ? 'day' : 'days'}`;
    const facts = `<dl class="kv">
        <dt>Born</dt><dd>${esc(p.born)}${p.bornIn ? `<div class="dim">${esc(p.bornIn)}</div>` : ''}</dd>
        ${p.alive ? `<dt>Birthday</dt><dd>${birthday} <span class="dim">(${today ? `${p.age} today` : `turns ${p.age + 1}`})</span></dd>` : `<dt>Died</dt><dd>${esc(p.died)}${p.diedIn ? `<div class="dim">${esc(p.diedIn)}</div>` : ''}</dd>`}
        ${p.alive ? `<dt>Lives in</dt><dd>${p.region ? `<a class="link" data-region="${p.region.id}">${esc(p.where ?? p.region.label)}</a>` : esc(p.where ?? '—')}${p.settled ? `<div class="dim">${parts(p.settled)}</div>` : ''}</dd>` : ''}
        ${p.alive && p.stage !== 'INFANT' && p.stage !== 'CHILD' ? `<dt>Household</dt><dd>${p.household.length ? `${p.household.length + 1} people` : 'Lives alone'}${p.income ? ` <span class="dim">· ${esc(p.income)}</span>` : ''}</dd>` : ''}
        ${p.alive ? `<dt>Home</dt><dd>${p.homeless ? '<span class="warn">No home</span>' : bLink(p.home)}</dd>` : ''}
        ${p.alive && (p.work || p.stage === 'ADULT') ? `<dt>Work</dt><dd>${p.work ? `${p.money?.job && p.money.working ? `${esc(p.money.job)} · ` : ''}${bLink(p.work)}` : p.money?.studying ? 'At college' : '<span class="warn">Looking for work</span>'}</dd>` : ''}
        ${p.alive && p.stage === 'RETIRED' && !p.work ? '<dt>Work</dt><dd>Retired</dd>' : ''}
        ${p.alive && p.school ? `<dt>School</dt><dd>${bLink(p.school)}</dd>` : ''}
        ${p.partner ? `<dt>${p.married ? (p.partner.sex === 'F' ? 'Wife' : 'Husband') : 'Partner'}</dt><dd>${chip(p.partner)}${p.married && p.marriedSince ? ` <span class="dim">married ${esc(yearOf(p.marriedSince))}</span>` : p.partnerSince ? ` <span class="dim">since ${esc(yearOf(p.partnerSince))}</span>` : ''}</dd>` : ''}
        ${p.latePartner ? `<dt>Late partner</dt><dd>${chip(p.latePartner)}</dd>` : ''}
        ${p.exes?.length ? `<dt>${p.exes.length === 1 ? 'Ex' : 'Exes'}</dt><dd>${p.exes.map((x) => chip(x)).join(' ')}</dd>` : ''}
      </dl>`;

    const c = p.counts;
    const tiles = `<div class="tiles">
        ${tile(c.kids, c.kids === 1 ? 'child' : 'children')}
        ${tile(c.grandkids, c.grandkids === 1 ? 'grandchild' : 'grandchildren')}
        ${tile(c.livingDesc === c.desc ? fmt(c.desc) : `${fmt(c.livingDesc)}<small>/${fmt(c.desc)}</small>`, c.livingDesc === c.desc ? 'descendants' : 'descendants alive')}
        ${tile(c.siblings, c.siblings === 1 ? 'sibling' : 'siblings')}
        ${tile(c.ancestors, 'known ancestors')}
        ${tile(c.founders, c.founders === 1 ? 'spawned ancestor' : 'spawned ancestors')}
        ${tile(c.towns, c.towns === 1 ? 'town lived in' : 'towns lived in')}
        ${tile(c.moves, c.moves === 1 ? 'move' : 'moves')}
        ${tile(c.yearsHere, c.yearsHere === 1 ? (p.alive ? 'year in this town' : 'year in last town') : p.alive ? 'years in this town' : 'years in last town')}
      </div>`;

    const family = `<div class="tree">
        ${gen('Grandparents', p.grandparents)}${gen('Parents', p.parents)}${gen('Siblings', p.siblings)}${gen('Children', p.children)}
        ${p.alive && p.household.length ? gen('Lives with', p.household) : ''}
      </div>`;
    const anyFamily = p.grandparents.length + p.parents.length + p.siblings.length + p.children.length + (p.alive ? p.household.length : 0) > 0;

    const story = p.story.length
      ? `<ol class="story">${p.story
          .map((s) => `<li><span class="date">${esc(s.date)}</span><span>${esc(s.text)}${s.refs?.length ? ` ${chips(s.refs)}` : ''}</span></li>`)
          .join('')}</ol>`
      : '';

    const friends = p.life?.friends.length
      ? `<div class="tree"><div class="gen"><div>${p.life.friends.map((f) => chip(f.ref, ` <small class="dim">${esc(f.how)}</small>`)).join('')}</div></div></div>`
      : '';
    el.innerHTML = head + now + btns + facts + tiles + section('life', 'Life', life(p)) + section('money', 'Money & work', money(p)) + section('friends', 'Friends', friends) + section('family', 'Family', anyFamily ? family : '') + section('story', 'Life story', story);
    el.scrollTop = keepScroll;
  }

  function life(p: PersonInfo): string {
    const l = p.life;
    if (!l) return '';
    const grown = p.stage === 'ADULT' || p.stage === 'RETIRED';
    const rows = [
      l.traits.length ? `<dt>Character</dt><dd><div class="chips">${l.traits.map((t) => `<span class="trait">${esc(t)}</span>`).join('')}</div></dd>` : '',
      l.origin ? `<dt>Background</dt><dd>${esc(l.origin)}</dd>` : '',
      l.mayor ? `<dt>Office</dt><dd><b>${esc(l.mayor)}</b></dd>` : '',
      l.travel ? `<dt>Travel</dt><dd>${esc(l.travel)}</dd>` : '',
      l.health.length ? `<dt>Health</dt><dd>${l.health.map((h) => `<span class="warn">${esc(h)}</span>`).join(' · ')}</dd>` : '',
      l.prison ? `<dt>Law</dt><dd><span class="warn">${esc(l.prison)}</span></dd>` : l.record ? `<dt>Law</dt><dd>${l.record} ${l.record === 1 ? 'conviction' : 'convictions'}</dd>` : '',
      l.business ? `<dt>${l.business.owner?.id === p.id ? 'Owns' : 'Works for'}</dt><dd>${bizLine(l.business, l.business.owner?.id === p.id)}</dd>` : l.employer ? `<dt>Employer</dt><dd>${esc(l.employer)}</dd>` : '',
      l.landlord ? `<dt>Landlord</dt><dd>${chip(l.landlord)}</dd>` : '',
      l.homesLet ? `<dt>Lets out</dt><dd>${l.homesLet.n} ${l.homesLet.n === 1 ? 'home' : 'homes'}${l.homesLet.town ? ` in ${esc(l.homesLet.town)}` : ''} <span class="dim">· ${usd(l.homesLet.value)}</span></dd>` : '',
      l.shares > 0.5 ? `<dt>Shares</dt><dd>${usd(l.shares)}</dd>` : '',
      grown || Math.round(l.worth) !== 0 ? `<dt>Net worth</dt><dd><b class="${l.worth < 0 ? 'warn' : ''}">${usd(l.worth)}</b></dd>` : '',
    ].join('');
    return rows ? `<dl class="kv">${rows}</dl>` : '';
  }

  /** A business in a line or three: name, what it is, who runs it, how it's doing. */
  function bizLine(b: BizInfo, mine: boolean): string {
    const name = b.building ? `<a class="link" data-building="${b.building}">${esc(b.name)}</a>` : esc(b.name);
    const who = !mine && b.owner ? ` · ${chip(b.owner)}` : '';
    const since = `since ${b.founded}${b.gen > 1 ? ` · generation ${b.gen}` : ''}`;
    return `${name}${who}<div class="dim">${esc(b.sector)} · ${b.staff} staff · ${since}</div>${mine ? `<div class="dim">Profit ${b.profit < 0 ? `<span class="warn">${usd(b.profit)}</span>` : usd(b.profit)} · took ${usd(b.drawn)}</div>` : ''}`;
  }

  function bizBlock(b: BizInfo): string {
    return `<h3 style="margin-top:10px">${esc(b.name)}</h3><dl class="kv">
        <dt>Business</dt><dd>${esc(b.sector)}</dd>
        <dt>Owner</dt><dd>${b.owner ? chip(b.owner) : '—'}${b.gen > 1 ? ` <span class="dim">· generation ${b.gen}</span>` : ''}</dd>
        ${b.founder && b.founder.id !== b.owner?.id ? `<dt>Founded by</dt><dd>${chip(b.founder)}</dd>` : ''}
        <dt>Since</dt><dd>${b.founded}</dd>
        <dt>Staff</dt><dd>${fmt(b.staff)}</dd>
        <dt>Revenue</dt><dd>${usd(b.revenue)} a year</dd>
        <dt>Profit</dt><dd>${b.profit < 0 ? `<span class="warn">${usd(b.profit)}</span>` : usd(b.profit)}</dd>
        <dt>In the bank</dt><dd>${b.cash < 0 ? `<span class="warn">${usd(b.cash)}</span>` : usd(b.cash)}</dd>
      </dl>`;
  }

  function money(p: PersonInfo): string {
    const m = p.money;
    if (!m) return '';
    if (!p.alive) {
      return `<dl class="kv"><dt>Education</dt><dd>${esc(m.edu)}</dd>${m.job || m.where ? `<dt>Last job</dt><dd>${esc(m.job ?? '')}${m.where ? `<div class="dim">${esc(m.where)}</div>` : ''}</dd>` : ''}</dl>`;
    }
    const grown = p.stage === 'ADULT' || p.stage === 'RETIRED';
    const kv = `<dl class="kv">
        <dt>Education</dt><dd>${esc(m.edu)}${m.studying ? `<div class="dim">${esc(m.studying)}</div>` : ''}</dd>
        ${grown ? `<dt>Status</dt><dd>${m.status.startsWith('Looking') ? `<span class="warn">${esc(m.status)}</span>` : esc(m.status)}</dd>` : ''}
        ${m.job && grown ? `<dt>${m.working ? 'Job' : 'Last job'}</dt><dd>${esc(m.job)}${m.where && m.working ? `<div class="dim">${esc(m.where)}</div>` : ''}</dd>` : ''}
        ${m.wage > 0 && grown ? `<dt>${m.working ? 'Pay' : 'Last pay'}</dt><dd>${usd(m.wage)} a year${m.peak > m.wage * 1.05 ? ` <span class="dim">· peak ${usd(m.peak)}</span>` : ''}</dd>` : ''}
        ${grown && m.income > 0 ? `<dt>Takes home</dt><dd>${usd(m.income)} a month</dd>` : ''}
        ${grown && m.exp >= 1 ? `<dt>Experience</dt><dd>${m.exp} ${m.exp === 1 ? 'year' : 'years'}</dd>` : ''}
        ${p.stage !== 'INFANT' ? `<dt>Aptitude</dt><dd>${esc(m.aptitude)}</dd>` : ''}
        ${grown || Math.round(m.cash) !== 0 ? `<dt>Savings</dt><dd>${m.cash < 0 ? `<span class="warn">${usd(m.cash)}</span>` : usd(m.cash)}</dd>` : ''}
        ${m.loan > 0 ? `<dt>Student loan</dt><dd>${usd(m.loan)}</dd>` : ''}
        ${m.hungry ? '<dt>Food</dt><dd><span class="warn">Going hungry</span></dd>' : ''}
      </dl>`;
    const h = m.hh;
    if (!h) return kv;
    const rows: [string, number][] = [
      ['Housing', h.housing], ['Food', h.food], ['Transport', h.transport], ['Tuition', h.tuition], ['Loans', h.loans], ['Everything else', h.other],
    ];
    const top = Math.max(h.income, h.spend, 1);
    const line = (k: string, v: number, cls = '') =>
      v > 0.5 ? `<div class="bud-row"><span>${k}</span><div class="bud-bar ${cls}"><div style="width:${Math.min(100, (v / top) * 100)}%"></div></div><b>${usd(v)}</b></div>` : '';
    const left = h.income - h.spend;
    const inc = [h.wages > 0.5 ? `wages ${usd(h.wages)}` : '', h.pensions > 0.5 ? `pensions ${usd(h.pensions)}` : '', h.benefits > 0.5 ? `benefits ${usd(h.benefits)}` : '', h.tax > 0.5 ? `tax −${usd(h.tax).slice(1)}` : '']
      .filter(Boolean).join(' · ');
    const home = h.tenure === 'No home'
      ? '<span class="warn">No home</span>'
      : `${esc(h.tenure)} · ${h.tenure === 'Rents' ? `${usd(h.rent)} a month` : `worth ${usd(h.homeValue)}`}${h.mortgage > 0 ? ` <span class="dim">· ${usd(h.mortgage)} left to pay</span>` : ''}`;
    const budget = `<div class="budget">
        <div class="bud-head"><span>Household of ${h.size} · a month</span><b class="${left < 0 ? 'warn' : ''}">${left >= 0 ? '+' : ''}${usd(left)}</b></div>
        ${line('Income', h.income, 'in')}
        ${inc ? `<div class="dim bud-note">${inc}</div>` : ''}
        ${rows.map(([k, v]) => line(k, v)).join('')}
      </div>
      <dl class="kv">
        <dt>Home</dt><dd>${home}${h.arrears > 0 ? `<div class="warn">${usd(h.arrears)} behind on rent</div>` : ''}</dd>
        <dt>Family savings</dt><dd>${h.savings < 0 ? `<span class="warn">${usd(h.savings)}</span>` : usd(h.savings)}</dd>
        ${h.fed < 0.97 ? `<dt>Food</dt><dd><span class="warn">${Math.round(h.fed * 100)}% of what they need</span></dd>` : ''}
      </dl>`;
    return kv + budget;
  }

  function region(r: RegionInfo) {
    shown = null;
    el.dataset.id = '';
    const max = Math.max(1, ...r.pyramid);
    const rows: string[] = [];
    for (let b = 20; b >= 0; b--) {
      const m = r.pyramid[b], f = r.pyramid[21 + b];
      if (b > 18 && !m && !f) continue;
      rows.push(`<div class="m"><div style="width:${(m / max) * 100}%"></div></div><div class="age">${b * 5}${b === 20 ? '+' : ''}</div><div class="f"><div style="width:${(f / max) * 100}%"></div></div>`);
    }
    const homesPct = r.homeCap ? Math.min(100, (r.occHomes / r.homeCap) * 100) : 0;
    const flows = (list: { label: string; count: number }[]) => list.map((f) => `${esc(f.label)} <b>${f.count}</b>`).join(', ') || '—';
    el.innerHTML = `<div class="insp-head"><div><h2>${esc(r.label)}</h2><div class="sub">${esc(r.country)}${r.loading ? `${r.country ? ' · ' : ''}Loading` : ''}</div></div><button class="close" data-action="close">×</button></div>
      <dl class="kv">
        <dt>Population</dt><dd><b>${fmt(r.pop)}</b> in ${fmt(r.households)} households</dd>
        <dt>Homes</dt><dd>${fmt(r.occHomes)} / ${fmt(r.homeCap)}${r.capKnown ? '' : ' <span class="dim">(est.)</span>'}<div class="bar"><div style="width:${homesPct}%"></div></div></dd>
        <dt>Jobs</dt><dd>${r.state === 'ACTIVE' ? `${fmt(r.occJobs)} / ` : ''}${fmt(r.jobCap)}</dd>
        <dt>School seats</dt><dd>${fmt(r.schoolCap)}</dd>
        <dt>This year</dt><dd>+${r.stats.births} born, −${r.stats.deaths} died, +${r.stats.inMig} in, −${r.stats.outMig} out</dd>
        <dt>Last year</dt><dd>+${r.lastYear.births} born, −${r.lastYear.deaths} died, +${r.lastYear.inMig} in, −${r.lastYear.outMig} out</dd>
        <dt>Came from</dt><dd class="flows-list">${flows(r.inflows)}</dd>
        <dt>Left for</dt><dd class="flows-list">${flows(r.outflows)}</dd>
        ${r.surnames.length ? `<dt>Families</dt><dd class="flows-list">${r.surnames.map((s) => `${esc(s.name)} <b>${s.count}</b>`).join(', ')}</dd>` : ''}
      </dl>
      <div class="btns">
        <button data-action="place" data-id="${r.id}" class="primary">Town details</button>
        <button data-action="pin" data-id="${r.id}" data-pinned="${r.pinned ? 1 : 0}" class="${r.pinned ? 'on' : ''}">${r.pinned ? 'Unpin' : 'Pin'}</button>
        <button data-action="fly" data-pos="${JSON.stringify([(r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2])}" data-zoom="14.5">Zoom in</button>
        <button class="dbg" data-action="debug" data-target="town" data-id="${r.id}">Debug</button>
      </div>
      ${r.history.length > 1 ? `<h3 style="margin-top:12px">Population by year</h3>${sparkline(r.history)}` : ''}
      ${r.pop ? `<h3 style="margin-top:12px">Ages ♂ / ♀</h3><div class="pyramid">${rows.join('')}</div>` : ''}`;
  }

  function building(b: BuildingInfo) {
    shown = null;
    el.dataset.id = '';
    const c = KIND_COLORS[b.kind];
    const cap = (used: number, total: number) => `${used} / ${total}<div class="bar"><div style="width:${total ? Math.min(100, (used / total) * 100) : 0}%"></div></div>`;
    el.innerHTML = `<div class="insp-head"><div><h2>${esc(b.name ?? KIND_NAMES[b.kind])}</h2>
      <div class="sub"><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:rgba(${c[0]},${c[1]},${c[2]},1)"></i> ${b.roles.join(' · ') || 'Unused'} · ${fmt(b.area)} m²</div></div>
      <button class="close" data-action="close">×</button></div>
      <dl class="kv">
        ${b.homeCap ? `<dt>Households</dt><dd>${cap(b.households, b.homeCap)}${b.reserved ? ` <span class="dim">${b.reserved} on the way</span>` : ''}</dd>` : ''}
        ${b.jobCap ? `<dt>Workers</dt><dd>${cap(b.workers, b.jobCap)}</dd>` : ''}
        ${b.schoolCap ? `<dt>Pupils</dt><dd>${cap(b.students, b.schoolCap)}</dd>` : ''}
        <dt>Type</dt><dd><select data-kind="${b.id}">${KIND_NAMES.map((n, k) => `<option value="${k}"${k === b.kind ? ' selected' : ''}>${n}</option>`).join('')}<option value="255">Remove</option></select></dd>
        <dt>Region</dt><dd>${esc(b.region)}</dd>
        <dt>Source</dt><dd>${b.id > 0 ? `<a class="link" href="https://www.openstreetmap.org/way/${b.id}" target="_blank" rel="noreferrer">OSM way ${b.id}</a>` : b.id < -(2 ** 52 + 2 ** 21) ? 'Address register' : 'Overture footprint'}</dd>
      </dl>
      <div class="btns"><button class="dbg" data-action="debug" data-target="building" data-id="${b.id}">Debug</button></div>
      ${b.biz ? bizBlock(b.biz) : ''}
      ${b.residents.length ? `<h3>Residents</h3><div class="tree"><div class="gen"><div>${chips(b.residents)}</div></div></div>` : ''}
      ${b.workerRefs.length ? `<h3 style="margin-top:10px">Workers</h3><div class="tree"><div class="gen"><div>${chips(b.workerRefs)}</div></div></div>` : ''}`;
  }

  return {
    show(info: PersonInfo | RegionInfo | BuildingInfo) {
      dock.classList.remove('hidden');
      dock.classList.toggle('person', info.type === 'personInfo');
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
      shown = null;
    },
    setFollowed(id: number | null) {
      followed = id;
      const b = el.querySelector('[data-action="follow"]');
      if (b) {
        b.classList.toggle('on', id != null && b.getAttribute('data-id') === String(id));
        b.textContent = b.classList.contains('on') ? 'Unfollow' : 'Follow';
      }
    },
  };
}
