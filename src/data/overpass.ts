/**
 * Per-region and per-super-tile Overpass queries, with polite fetching:
 * one request at a time (the caller serializes), exponential back-off on 429/50x,
 * and rotation across public endpoints.
 */
import type { BBox } from '../shared/types';

const ROAD_RE =
  '^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|pedestrian|footway|path|cycleway|steps|road)$';

function bb(b: BBox) {
  return `${b[1]},${b[0]},${b[3]},${b[2]}`;
}

/** Everything one ACTIVE region needs: buildings, routable ways, land use, school grounds, parks, POIs. */
export function regionQuery(b: BBox): string {
  const x = bb(b);
  return `[out:json][timeout:120];
(
  way["building"](${x});
  way["highway"~"${ROAD_RE}"](${x});
  way["landuse"~"^(residential|commercial|retail|industrial)$"](${x});
  way["amenity"~"^(school|kindergarten|college|university)$"](${x});
  way["leisure"~"^(park|playground|sports_centre|pitch|stadium|garden)$"](${x});
  node["shop"](${x});
  node["amenity"](${x});
  node["office"](${x});
  node["tourism"](${x});
  node["leisure"](${x});
  node["craft"](${x});
);
(._;>;);
out body qt;`;
}

/** The cheap wide query: major roads (the inter-city network) and settlements. */
export function tileQuery(b: BBox): string {
  const x = bb(b);
  return `[out:json][timeout:180];
way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link)$"](${x})->.w;
.w out body qt;
node(w.w);
out skel qt;
node["place"~"^(city|town|village|hamlet)$"](${x});
out body qt;`;
}

export type Status = (msg: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runOverpass(query: string, endpoints: string[], status: Status, maxAttempts = 9): Promise<string> {
  let lastErr = '';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ep = endpoints[attempt % endpoints.length];
    const host = new URL(ep).host;
    try {
      status(attempt ? `retrying via ${host} (attempt ${attempt + 1})` : `downloading from ${host}`);
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) {
        // Overpass reports query timeouts inside a 200 response.
        if (/"remark":\s*"runtime error/.test(text.slice(-2000))) throw new Error('Overpass runtime error');
        return text;
      }
      lastErr = `HTTP ${res.status}`;
    } catch (e) {
      lastErr = (e as Error).message;
    }
    const wait = Math.min(60000, 2000 * 2 ** Math.floor(attempt / endpoints.length)) + Math.random() * 1000;
    status(`${host}: ${lastErr}; waiting ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
  throw new Error(`Overpass failed: ${lastErr}`);
}
