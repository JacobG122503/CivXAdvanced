/** Stats HUD: the ACTIVE regions' people and the whole world's totals. */
import type { StatsMsg } from '../shared/messages';
import { fmt } from '../render/layers';
import { sparkline } from './inspector';

export function initHud() {
  const el = document.getElementById('hud-body')!;
  return {
    update(s: StatsMsg, loading: string) {
      const stat = (v: string, k: string, title = '') => `<div class="stat" title="${title}"><b>${v}</b><span>${k}</span></div>`;
      const hist = s.history.map((h) => h.pop);
      el.innerHTML = `
        <div class="grid">
          ${stat(fmt(s.worldPop), 'world population')}
          ${stat(fmt(s.activePop), 'individuals')}
          ${stat(String(s.migrating), 'migrating now')}
          ${stat(`${s.births} / ${s.deaths}`, 'births / deaths')}
          ${stat(s.activePop ? Math.round(s.employment * 100) + '%' : '—', 'adults employed')}
          ${stat(s.activePop ? s.avgAge.toFixed(1) : '—', 'average age')}
          ${stat(fmt(s.households), 'households')}
          ${stat(`${s.activeRegions}`, 'active regions')}
          ${stat(fmt(s.aggregateRegions), 'aggregate regions')}
        </div>
        ${hist.length > 1 ? `<div>${sparkline(hist, 296, 34)}</div>` : ''}
        <div class="tech">
          streets: ${fmt(s.graphNodes)} nodes · inter-city: ${fmt(s.interCityEdges)} edges in ${s.tiles} tiles · known regions ${fmt(s.knownRegions)}<br/>
          route queue ${s.routeQueue} · route cache hits ${Math.round(s.cacheHit * 100)}%${loading ? ` · <span style="color:var(--warn)">${loading}</span>` : ''}
        </div>`;
    },
  };
}
