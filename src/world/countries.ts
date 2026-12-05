/**
 * Which country a point is in, from the bundled Natural Earth 1:50m boundaries (world-atlas).
 * Points just off a coast or between polygons fall back to the nearest country.
 */
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import atlas from 'world-atlas/countries-50m.json';

type Ring = number[][];
interface Country {
  name: string;
  bbox: [number, number, number, number];
  polys: Ring[][];
}

let countries: Country[] | null = null;

function load(): Country[] {
  const topo = atlas as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
  const fc = feature(topo, topo.objects.countries);
  const out: Country[] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys: Ring[][] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    if (!polys.length) continue;
    const bbox: Country['bbox'] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of polys)
      for (const [x, y] of p[0]) {
        if (x < bbox[0]) bbox[0] = x;
        if (y < bbox[1]) bbox[1] = y;
        if (x > bbox[2]) bbox[2] = x;
        if (y > bbox[3]) bbox[3] = y;
      }
    out.push({ name: f.properties?.name ?? '', bbox, polys });
  }
  return out;
}

function inRing(r: Ring, x: number, y: number) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The Natural Earth name of the country at a point ('' far out at sea). */
export function countryAt(lng: number, lat: number): string {
  countries ??= load();
  for (const c of countries) {
    const b = c.bbox;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    for (const p of c.polys) if (inRing(p[0], lng, lat) && !p.slice(1).some((h) => inRing(h, lng, lat))) return c.name;
  }
  // Nearest boundary vertex within a few degrees.
  const k = Math.cos((lat * Math.PI) / 180);
  let best = '', bestD = 3 * 3;
  for (const c of countries) {
    const b = c.bbox;
    if (lng < b[0] - 3 || lng > b[2] + 3 || lat < b[1] - 3 || lat > b[3] + 3) continue;
    for (const p of c.polys)
      for (const [x, y] of p[0]) {
        const d = ((x - lng) * k) ** 2 + (y - lat) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c.name;
        }
      }
  }
  return best;
}
