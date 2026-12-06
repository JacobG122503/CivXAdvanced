/** The report shown when a year skip ends. */
import type { PersonRef, SkipFavs, SkipSummaryMsg, TownRef } from '../shared/messages';
import { fmt } from '../render/layers';
import { chip, usd } from './people';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function change(before: number, after: number, kind: 'count' | 'pct' | 'years' = 'count') {
  const d = after - before;
  if (Math.abs(d) < (kind === 'count' ? 0.5 : 0.05)) return '<em class="dim">±0</em>';
  const cls = d > 0 ? 'up' : 'down';
  const s = d > 0 ? '+' : '−';
  const v = Math.abs(d);
  const txt = kind === 'pct' ? `${(v * 100).toFixed(0)} pts` : kind === 'years' ? v.toFixed(1) : fmt(Math.round(v));
  return `<em class="${cls}">${s}${txt}</em>`;
}

function moneyChange(before: number, after: number) {
  const d = after - before;
  if (Math.abs(d) < 0.5) return '<em class="dim">±0</em>';
  return `<em class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${usd(Math.abs(d))}</em>`;
}

const town = (name: string, id: number) => (id >= 0 ? `<a class="link" data-town="${id}">${esc(name)}</a>` : esc(name));
const who = (id: number, name: string) => `<a class="link" data-person="${id}">${esc(name)}</a>`;

/** Text with people and towns woven in. */
function bits(xs: (string | PersonRef | TownRef)[]) {
  return xs.map((x) => (typeof x === 'string' ? esc(x) : 'town' in x ? town(x.town, x.id) : `<a class="link" data-person="${x.id}">${x.spawned ? '★ ' : ''}${esc(x.name)}</a>`)).join('');
}

function favorites(f: SkipFavs, stat: (v: string, k: string, delta?: string) => string) {
  const rows = f.list
    .map(
      (e) => `<div class="sum-fav ${e.who.alive ? '' : 'gone'}">
        <div>${chip(e.who)}</div>
        <div>${e.facts.length ? e.facts.map(bits).join('<span class="dim"> · </span>') : '<span class="dim">Same as before</span>'}</div>
        <div class="dim">${e.where ? town(e.where.town, e.where.id) : ''}${e.doing ? `<br>${esc(e.doing)}` : ''}</div>
      </div>`,
    )
    .join('');
  return `<section class="sum-favsec"><h3>♥ Your favorites</h3>
    <div class="sum-grid five">
      ${stat(fmt(f.alive[1]), 'alive', change(f.alive[0], f.alive[1]))}
      ${stat(fmt(f.died), 'died')}
      ${stat(fmt(f.couples), 'got together')}
      ${stat(fmt(f.weddings), 'married')}
      ${stat(fmt(f.splits), 'split up')}
      ${stat(fmt(f.moved), 'moved town')}
      ${stat(fmt(f.kids), 'children born')}
      ${stat(fmt(f.grandkids), 'grandchildren born')}
      ${stat(fmt(f.later), 'great-grandchildren+')}
      ${stat(fmt(f.towns), f.towns === 1 ? 'town now' : 'towns now')}
    </div>
    <div class="sum-favs">${rows}</div></section>`;
}

export interface SummaryActions {
  selectPerson: (id: number) => void;
  openTown: (regionId: number) => void;
  /** The report was closed (time moves again). */
  closed: () => void;
}

/** The economy and society over the skip. */
function society(x: SkipSummaryMsg['society'], stat: (v: string, k: string, d?: string) => string) {
  const times = (v: number) => (v >= 10 ? `×${fmt(Math.round(v))}` : `×${v.toFixed(2)}`);
  return `<h3>Economy &amp; society</h3><div class="sum-grid five">
    ${stat(times(x.inflation), 'prices')}
    ${stat(times(x.stocks), 'stock market')}
    ${stat(fmt(x.recessions), x.recessions === 1 ? 'year of recession' : 'years of recession')}
    ${stat(fmt(x.crashes), x.crashes === 1 ? 'stock crash' : 'stock crashes')}
    ${stat(fmt(x.founded), 'businesses started')}
    ${stat(fmt(x.bankrupt), 'went bust')}
    ${stat(fmt(x.elections), 'elections')}
    ${stat(fmt(x.crimes), 'crimes')}
    ${x.murders ? stat(fmt(x.murders), x.murders === 1 ? 'murder' : 'murders') : ''}
    ${stat(fmt(x.jailed), 'sent to prison')}
    ${stat(fmt(x.hospital), 'hospital stays')}
    ${x.homesBuilt ? stat(fmt(x.homesBuilt), 'homes built') : ''}
    ${x.rentalsBought ? stat(fmt(x.rentalsBought), 'homes bought to let') : ''}
    ${x.feuds ? stat(fmt(x.feuds), 'inheritance feuds') : ''}
    ${x.refused ? stat(fmt(x.refused), 'turned away at a border') : ''}
    ${x.reforms ? stat(fmt(x.reforms), x.reforms === 1 ? 'currency reform' : 'currency reforms') : ''}
  </div>`;
}

export function initSummary(a: SummaryActions) {
  const el = document.getElementById('summary')!;
  const title = document.getElementById('sum-title')!;
  const body = document.getElementById('sum-body')!;
  const close = () => {
    if (el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    a.closed();
  };
  document.getElementById('sum-close')!.onclick = close;
  el.onclick = (e) => {
    if (e.target === el) return close();
    const t = (e.target as HTMLElement).closest('[data-person], [data-town]') as HTMLElement | null;
    if (!t) return;
    close();
    if (t.dataset.person) a.selectPerson(+t.dataset.person);
    else a.openTown(+t.dataset.town!);
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.classList.contains('hidden')) close();
  });

  return {
    show(s: SkipSummaryMsg) {
      const years = Math.round(s.years);
      title.textContent = s.label ? `${s.label} later` : `${years.toLocaleString()} year${years === 1 ? '' : 's'} later`;
      const stat = (v: string, k: string, delta = '') => `<div class="stat"><b>${v}${delta}</b><span>${k}</span></div>`;
      const [pb, pa] = s.world;
      const growth = pb ? ((pa - pb) / pb) * 100 : 0;
      const list = (rows: string[][]) =>
        rows.length ? `<div class="sum-list">${rows.map((r) => r.map((c, i) => `<span${i ? ' class="dim"' : ''}>${c}</span>`).join('')).join('')}</div>` : '<div class="dim">—</div>';
      const named = (xs: { name: string; count: number }[]) => list(xs.map((x) => [esc(x.name), String(x.count), '']));

      const stageNames = ['Under 5', '5–11', '12–17', '18–64', '65+'];
      const ages = list(stageNames.map((n, i) => [n, fmt(s.stages[0][i]), `${fmt(s.stages[1][i])} ${change(s.stages[0][i], s.stages[1][i])}`]));
      const towns = list(s.towns.map((t) => [town(t.name, t.id), fmt(Math.round(t.before)), `${fmt(Math.round(t.after))} ${change(t.before, t.after)}`]));
      const flows = list(s.flows.map((f) => [`${town(f.from, f.fromId)} → ${town(f.to, f.toId)}`, fmt(f.count), '']));

      const people: string[][] = [];
      if (s.oldest) people.push(['Oldest living', who(s.oldest.id, s.oldest.name), `${s.oldest.age}`]);
      if (s.oldestDeath) people.push(['Oldest to die', who(s.oldestDeath.id, s.oldestDeath.name), `${s.oldestDeath.age}`]);
      if (s.mostKids) people.push(['Most children', who(s.mostKids.id, s.mostKids.name), `${s.mostKids.count}`]);
      if (s.biggest) people.push(['Biggest household', who(s.biggest.id, `${s.biggest.name} family`), `${s.biggest.size}`]);

      body.innerHTML = `
        <p class="sum-sub">${esc(s.from)} → ${esc(s.to)}</p>
        <div class="sum-grid five">
          ${stat(fmt(Math.round(pa)), `population (${growth >= 0 ? '+' : ''}${growth.toFixed(1)}%)`, change(pb, pa))}
          ${stat(fmt(s.births), 'born')}
          ${stat(fmt(s.deaths), `died${s.deathAge ? ` · avg age ${s.deathAge.toFixed(0)}` : ''}`)}
          ${stat(fmt(s.couples), 'couples formed')}
          ${stat(fmt(s.weddings), 'weddings')}
          ${stat(fmt(s.divorces), 'divorces')}
          ${stat(fmt(Math.round(s.households[1])), 'households', change(s.households[0], s.households[1]))}
          ${stat(`${Math.round(s.employment[1] * 100)}%`, 'adults employed', change(s.employment[0], s.employment[1], 'pct'))}
          ${stat(s.avgAge[1].toFixed(1), 'average age', change(s.avgAge[0], s.avgAge[1], 'years'))}
          ${stat(fmt(s.moved), 'moved between towns')}
        </div>
        ${s.money ? `<h3>Money &amp; work</h3><div class="sum-grid five">
          ${stat(usd(s.money.income[1]), 'median income a year', moneyChange(s.money.income[0], s.money.income[1]))}
          ${stat(usd(s.money.wealth[1]), 'median net worth', moneyChange(s.money.wealth[0], s.money.wealth[1]))}
          ${stat(`${Math.round(s.money.degrees[1] * 100)}%`, 'with a degree', change(s.money.degrees[0], s.money.degrees[1], 'pct'))}
          ${stat(fmt(s.money.homeless[1]), 'without a home', change(s.money.homeless[0], s.money.homeless[1]))}
          ${stat(fmt(s.money.graduates), 'graduated')}
          ${stat(fmt(s.money.freshmen), 'started college')}
          ${stat(fmt(s.money.promotions), 'promotions')}
          ${stat(fmt(s.money.layoffs), 'lost their job')}
          ${stat(fmt(s.money.homesBought), 'homes bought')}
          ${stat(fmt(s.money.evictions), 'evictions')}
        </div>` : ''}
        ${s.society ? society(s.society, stat) : ''}
        ${s.favs ? favorites(s.favs, stat) : ''}
        <div class="sum-cols">
          <section><h3>Towns</h3>${towns}</section>
          <section><h3>Ages <span class="dim">then · now</span></h3>${ages}</section>
          <section><h3>Popular baby names</h3><div class="sum-cols">${named(s.boys)}${named(s.girls)}</div></section>
          <section><h3>Most common family names</h3>${named(s.surnames)}</section>
          <section><h3>People</h3>${list(people)}</section>
          <section><h3>Biggest moves</h3>${flows}</section>
        </div>`;
      el.classList.remove('hidden');
    },
  };
}
