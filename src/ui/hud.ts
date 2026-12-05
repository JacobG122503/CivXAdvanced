/** The population panel: how many people, how this year is going, and who they are. */
import type { StatsMsg } from '../shared/messages';
import { fmt, STAGE_COLORS } from '../render/layers';
import { sparkline } from './inspector';

const STAGE_NAMES = ['Infant', 'Child', 'Student', 'Adult', 'Retired'];

export function initHud() {
  const el = document.getElementById('hud-body')!;
  return {
    update(s: StatsMsg) {
      const stat = (v: string, k: string) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`;
      const net = s.births - s.deaths;
      const total = s.stages.reduce((a, b) => a + b, 0);
      const rgb = (i: number) => `rgb(${STAGE_COLORS[i][0]},${STAGE_COLORS[i][1]},${STAGE_COLORS[i][2]})`;
      const ages = total
        ? `<div class="agebar">${s.stages.map((n, i) => (n ? `<i style="width:${(n / total) * 100}%;background:${rgb(i)}"></i>` : '')).join('')}</div>
           <div class="legend">${s.stages.map((n, i) => `<span><i style="background:${rgb(i)}"></i>${STAGE_NAMES[i]} ${fmt(n)}</span>`).join('')}</div>`
        : '';
      const hist = s.history;
      const spark =
        hist.length > 1
          ? `<div class="spark-wrap">${sparkline(hist.map((h) => h.pop), 296, 34)}<div class="spark-years"><span>${hist[0].year}</span><span>${hist[hist.length - 1].year}</span></div></div>`
          : '';
      el.innerHTML = `
        <div class="pop"><b>${fmt(s.worldPop)}</b><span>people</span>${
          net ? `<span class="${net > 0 ? 'up' : 'down'}">${net > 0 ? '+' : '−'}${fmt(Math.abs(net))} this year</span>` : ''
        }</div>
        <div class="grid">
          ${stat(fmt(s.births), 'born this year')}
          ${stat(fmt(s.deaths), 'died this year')}
          ${stat(fmt(s.migrating), 'moving town')}
          ${stat(s.activePop ? Math.round(s.employment * 100) + '%' : '—', 'adults working')}
          ${stat(s.activePop ? s.avgAge.toFixed(1) : '—', 'average age')}
          ${stat(fmt(s.households), 'households')}
          ${stat(fmt(s.everLived), 'ever lived')}
          ${stat(String(s.generations), s.generations === 1 ? 'generation' : 'generations')}
          ${stat(fmt(s.countries), s.countries === 1 ? 'country' : 'countries')}
        </div>
        ${ages}
        ${spark}`;
    },
  };
}
