/**
 * Per-region and per-super-tile Overpass queries, fetched from whichever public server answers
 * first (see runOverpass).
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
let startAt = 0;

/** One request to one server: the JSON text, or an error. */
async function fetchOne(ep: string, query: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(ep, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(query),
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!text.trimStart().startsWith('{')) throw new Error('not JSON');
  if (/"remark":\s*"runtime error/.test(text.slice(-2000))) throw new Error('Overpass runtime error');
  return text;
}

/**
 * Run a query on the public Overpass servers, hedged: it starts on the first server, and if that
 * hasn't answered within `hedgeMs` (or fails), the next one is asked too, and so on. The first good
 * answer wins and the rest are cancelled. A slow or overloaded server (which can take a minute just
 * to say 502) no longer holds anything up. Only if every server fails is there a pause and a retry.
 */
export async function runOverpass(query: string, endpoints: string[], status: Status, rounds = 3, hedgeMs = 4000): Promise<string> {
  let lastErr = '';
  for (let round = 0; round < rounds; round++) {
    const ctrls: AbortController[] = [];
    // Downloads running side by side start on different servers (each server only takes a request
    // or two at a time from one user), and each retry round starts somewhere new.
    const first = startAt++;
    const order = endpoints.map((_, i) => endpoints[(i + first + round) % endpoints.length]);
    const text = await new Promise<string | null>((resolve) => {
      let next = 0, running = 0, done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (v: string | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      };
      const launch = () => {
        clearTimeout(timer);
        if (done || next >= order.length) return;
        const ep = order[next++];
        const host = new URL(ep).host;
        status(`downloading from ${host}`);
        const ac = new AbortController();
        ctrls.push(ac);
        running++;
        fetchOne(ep, query, ac.signal).then(finish, (e: Error) => {
          running--;
          lastErr = `${host}: ${e.message}`;
          if (done) return;
          if (next < order.length) launch();
          else if (!running) finish(null);
        });
        timer = setTimeout(launch, hedgeMs);
      };
      launch();
    });
    for (const c of ctrls) c.abort();
    if (text) return text;
    const wait = Math.min(30000, 2000 * 2 ** round) + Math.random() * 1000;
    status(`${lastErr}; waiting ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
  throw new Error(`Overpass failed: ${lastErr}`);
}
