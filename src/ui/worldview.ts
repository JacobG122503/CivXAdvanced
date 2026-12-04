/** The "watch it spread" view: zoom out to frame every populated region, flows and markers on. */
import type { Map as MLMap } from 'maplibre-gl';
import type { RegionsMsg } from '../shared/messages';

export function worldOverview(map: MLMap, rm: RegionsMsg | null) {
  if (!rm || !rm.n) {
    map.flyTo({ zoom: 8, duration: 1500 });
    return;
  }
  let w = 180, s = 90, e = -180, n = -90;
  for (let i = 0; i < rm.n; i++) {
    if (rm.pop[i] <= 0 && rm.state[i] < 2) continue;
    w = Math.min(w, rm.lng[i]);
    e = Math.max(e, rm.lng[i]);
    s = Math.min(s, rm.lat[i]);
    n = Math.max(n, rm.lat[i]);
  }
  if (w > e) return;
  const pad = Math.max(0.15, (e - w) * 0.15, (n - s) * 0.15);
  map.fitBounds([[w - pad, s - pad], [e + pad, n + pad]], { padding: 80, maxZoom: 11, duration: 1800 });
}
