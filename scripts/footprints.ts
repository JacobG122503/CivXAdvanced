/**
 * Coverage check for one place: OSM buildings alone vs OSM + Overture footprints.
 *   npx tsx scripts/footprints.ts <lon> <lat> [region.json to save/reuse]
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { CONFIG } from '../src/config';
import { regionQuery, runOverpass } from '../src/data/overpass';
import { overtureRegion } from '../src/data/overture';
import { parseRegion } from '../src/data/parse';
import { Grid } from '../src/shared/geo';
import { KIND_NAMES } from '../src/shared/types';

const [lonArg, latArg, file] = process.argv.slice(2);
const grid = new Grid(CONFIG.regionSizeDeg);
const rid = grid.idOf(+lonArg, +latArg);
const bbox = grid.bbox(rid);

let t = performance.now();
let text: string;
if (file && existsSync(file)) text = readFileSync(file, 'utf8');
else {
  text = await runOverpass(regionQuery(bbox), CONFIG.overpassEndpoints, (s) => console.log('  overpass:', s));
  if (file) writeFileSync(file, text);
}
const elements = JSON.parse(text).elements;
console.log(`OSM: ${elements.length} elements, ${(performance.now() - t).toFixed(0)} ms`);

t = performance.now();
const ov = await overtureRegion(bbox, () => {});
console.log(`Overture ${ov.release}: ${ov.buildings.length} non-OSM footprints, ${ov.addresses.length} address points, ${(performance.now() - t).toFixed(0)} ms`);

const summary = (label: string, extras = ov.buildings.slice(0, 0), addresses = ov.addresses.slice(0, 0)) => {
  const r = parseRegion(elements, rid, bbox, extras, addresses);
  const b = r.sim.buildings;
  const kinds = new Array(KIND_NAMES.length).fill(0);
  let homes = 0, jobs = 0;
  for (let i = 0; i < b.count; i++) {
    kinds[b.kind[i]]++;
    homes += b.homeCap[i];
    jobs += b.jobCap[i];
  }
  console.log(`${label}: ${b.count} buildings | ${KIND_NAMES.map((n, k) => `${n} ${kinds[k]}`).join(', ')} | ${homes} homes, ${jobs} jobs`);
};
summary('OSM only     ');
summary('OSM + Overture', ov.buildings);
summary('+ addresses   ', ov.buildings, ov.addresses);
