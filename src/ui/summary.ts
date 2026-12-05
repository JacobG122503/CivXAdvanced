/** The report shown when a year skip ends. */
import type { SkipSummaryMsg } from '../shared/messages';
import { fmt } from '../render/layers';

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

export function initSummary() {
  const el = document.getElementById('summary')!;
  const title = document.getElementById('sum-title')!;
  const body = document.getElementById('sum-body')!;
  const close = () => el.classList.add('hidden');
  document.getElementById('sum-close')!.onclick = close;
  el.onclick = (e) => {
    if (e.target === el) close();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.classList.contains('hidden')) close();
  });

  return {
    show(s: SkipSummaryMsg) {
      const years = Math.round(s.years);
      title.textContent = `${years.toLocaleString()} year${years === 1 ? '' : 's'} later`;
      const stat = (v: string, k: string, delta = '') => `<div class="stat"><b>${v}${delta}</b><span>${k}</span></div>`;
      const [pb, pa] = s.world;
      const growth = pb ? ((pa - pb) / pb) * 100 : 0;
      const list = (rows: string[][]) =>
        rows.length ? `<div class="sum-list">${rows.map((r) => r.map((c, i) => `<span${i ? ' class="dim"' : ''}>${c}</span>`).join('')).join('')}</div>` : '<div class="dim">—</div>';
      const named = (xs: { name: string; count: number }[]) => list(xs.map((x) => [esc(x.name), String(x.count), '']));

      const stageNames = ['Under 5', '5–11', '12–17', '18–64', '65+'];
      const ages = list(stageNames.map((n, i) => [n, fmt(s.stages[0][i]), `${fmt(s.stages[1][i])} ${change(s.stages[0][i], s.stages[1][i])}`]));
      const towns = list(s.towns.map((t) => [esc(t.name), fmt(Math.round(t.before)), `${fmt(Math.round(t.after))} ${change(t.before, t.after)}`]));
      const flows = list(s.flows.map((f) => [`${esc(f.from)} → ${esc(f.to)}`, fmt(f.count), '']));

      const people: string[][] = [];
      if (s.oldest) people.push(['Oldest living', esc(s.oldest.name), `${s.oldest.age}`]);
      if (s.oldestDeath) people.push(['Oldest to die', esc(s.oldestDeath.name), `${s.oldestDeath.age}`]);
      if (s.mostKids) people.push(['Most children', esc(s.mostKids.name), `${s.mostKids.count}`]);
      if (s.biggest) people.push(['Biggest household', `${esc(s.biggest.name)} family`, `${s.biggest.size}`]);

      body.innerHTML = `
        <p class="sum-sub">${esc(s.from)} → ${esc(s.to)}</p>
        <div class="sum-grid">
          ${stat(fmt(Math.round(pa)), `population (${growth >= 0 ? '+' : ''}${growth.toFixed(1)}%)`, change(pb, pa))}
          ${stat(fmt(s.births), 'born')}
          ${stat(fmt(s.deaths), `died${s.deathAge ? ` · avg age ${s.deathAge.toFixed(0)}` : ''}`)}
          ${stat(fmt(s.couples), 'couples formed')}
          ${stat(fmt(Math.round(s.households[1])), 'households', change(s.households[0], s.households[1]))}
          ${stat(`${Math.round(s.employment[1] * 100)}%`, 'adults employed', change(s.employment[0], s.employment[1], 'pct'))}
          ${stat(s.avgAge[1].toFixed(1), 'average age', change(s.avgAge[0], s.avgAge[1], 'years'))}
          ${stat(fmt(s.moved), 'moved between towns')}
        </div>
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
