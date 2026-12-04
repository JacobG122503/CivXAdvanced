/**
 * Headless check of the simulation core, no browser needed.
 *   npx tsx scripts/headless.ts <region.json> <tile.json> [years]
 * region.json: an Overpass response for one region cell (the world starts at the middle of its nodes).
 * tile.json:   an Overpass response for the major roads + places around it.
 */
import { readFileSync } from 'fs';
import { CONFIG } from '../src/config';
import { parseRegion, parseTile } from '../src/data/parse';
import { Grid } from '../src/shared/geo';
import { cohortPop } from '../src/sim/aggregate';
import { Sim } from '../src/sim/sim';
import { DAY, YEAR_DAYS } from '../src/sim/clock';
import { MODE } from '../src/world/roadGraph';
import type { AnyMsg } from '../src/shared/messages';

const [regionFile, tileFile, yearsArg, seedArg] = process.argv.slice(2);
if (!regionFile || !tileFile) {
  console.error('usage: tsx scripts/headless.ts <region.json> <tile.json> [years]');
  process.exit(1);
}
const years = Number(yearsArg ?? 120);

const msgs: AnyMsg[] = [];
const sim = new Sim((m) => {
  if (m.type === 'toast') console.log('  toast:', m.text);
  msgs.push(m);
});
const regionJson = JSON.parse(readFileSync(regionFile, 'utf8'));
const center = ((): [number, number] => {
  const lngs: number[] = [], lats: number[] = [];
  for (const e of regionJson.elements) if (e.type === 'node') { lngs.push(e.lon); lats.push(e.lat); }
  lngs.sort((a, b) => a - b);
  lats.sort((a, b) => a - b);
  return [lngs[lngs.length >> 1], lats[lats.length >> 1]];
})();
sim.newWorld(center);

const grid = new Grid(CONFIG.regionSizeDeg);
const rid = grid.idOf(center[0], center[1]);
const bbox = grid.bbox(rid);

let t = performance.now();
const tileJson = JSON.parse(readFileSync(tileFile, 'utf8'));
const tile = parseTile(tileJson.elements, 1, [bbox[0] - 1, bbox[1] - 1, bbox[2] + 1, bbox[3] + 1]);
sim.onTileData(tile.sim);
sim.interCity.rebuild();
console.log(`tile: ${tile.sim.places.count} places, inter-city ${sim.interCity.nodeCount} nodes / ${sim.interCity.edgeCount} edges, ${(performance.now() - t).toFixed(0)} ms`);

t = performance.now();
const region = parseRegion(regionJson.elements, rid, bbox);
sim.onRegionData(region.sim);
const g = sim.router.graph!;
console.log(`region ${rid}: ${region.sim.buildings.count} buildings, graph ${g.nodeCount} nodes, ${g.componentCount} components, ${(performance.now() - t).toFixed(0)} ms`);
const r = sim.regions.get(rid)!;
console.log(`  capacity: ${r.homeCap} homes, ${r.jobCap} jobs, ${r.schoolCap} seats; candidates ${sim.regions.candidatesFor(r).length}`);

// Routing: corner to corner across town.
t = performance.now();
{
  const a: [number, number] = [bbox[0] + 0.008, bbox[1] + 0.008], b: [number, number] = [bbox[2] - 0.008, bbox[3] - 0.008];
  const s = g.nearestNode(a[0], a[1], 2000), d = g.nearestNode(b[0], b[1], 2000);
  const drive = sim.router.route(a, s, d, b, MODE.DRIVE), walk = sim.router.route(a, s, d, b, MODE.WALK);
  console.log(`route: drive ${((drive?.dist ?? 0) / 1000).toFixed(2)} km in ${((drive?.total ?? 0) / 60).toFixed(1)} min, walk ${((walk?.dist ?? 0) / 1000).toFixed(2)} km, ${(performance.now() - t).toFixed(1)} ms`);
}

// Seed and run one day with movement.
sim.seedPeople({ n: Number(seedArg ?? 60), lng: center[0], lat: center[1] });
console.log(`seeded ${sim.alive.length} people; employed ${sim.alive.filter((p) => p.workId != null).length}, in school ${sim.alive.filter((p) => p.schoolId != null).length}`);
const counts = new Map<string, number>();
let maxCommuting = 0;
t = performance.now();
for (let m = 0; m < 24 * 60; m++) {
  sim.advance(60);
  sim.router.process(50, (job, path) => (sim as unknown as { onRoute: (a: number, b: number, c: unknown) => void }).onRoute(job.personId, job.target, path));
  const c = sim.alive.filter((p) => p.state === 'COMMUTING').length;
  maxCommuting = Math.max(maxCommuting, c);
  if (m % 60 === 0) for (const p of sim.alive) counts.set(p.state, (counts.get(p.state) ?? 0) + 1);
}
console.log(`one day: ${(performance.now() - t).toFixed(0)} ms, peak commuting ${maxCommuting}, routes computed ${sim.router.computed}, cache hits ${sim.router.hits}`);
console.log('  hourly state samples:', Object.fromEntries(counts));

// Skip decades (day steps).
sim.beginSkip(years * YEAR_DAYS * DAY);
t = performance.now();
for (let y = 1; y <= years; y++) {
  sim.advance(YEAR_DAYS * DAY);
  if (y % 10 === 0 || y === years) {
    let agg = 0, aggPop = 0;
    for (const q of sim.regions.all()) {
      const n = cohortPop(q.cohort);
      if (n > 0) {
        agg++;
        aggPop += n;
      }
    }
    const today = sim.clock.day;
    const adults = sim.alive.filter((p) => p.lifeStage === 'ADULT');
    const avgAge = sim.alive.reduce((s, p) => s + p.ageYears(today), 0) / Math.max(1, sim.alive.length);
    console.log(
      `year ${sim.clock.year}: individuals ${sim.alive.length} (homes used ${r.occHomes}/${r.homeCap}, employed ${adults.filter((p) => p.workId != null).length}/${adults.length}, avg age ${avgAge.toFixed(1)}), ` +
        `aggregate regions ${agg} with ${aggPop}, flows ${sim.flows.size}, births/deaths last yr ${sim.lastYearBirths}/${sim.lastYearDeaths}, graveyard ${sim.graveyard.size}, ${(performance.now() - t).toFixed(0)} ms`,
    );
  }
}

// Save / load round trip.
const saved = JSON.parse(JSON.stringify(sim.save()));
const sim2 = new Sim(() => {});
sim2.load(saved);
console.log(`save: ${(JSON.stringify(saved).length / 1e6).toFixed(2)} MB, reloaded ${sim2.alive.length} people, ${sim2.regions.size} regions`);

// Dehydrate + rehydrate the start region: the count must survive the round trip.
{
  sim.endSkip();
  const before = sim.alive.filter((p) => p.regionId === rid && p.state !== 'MIGRATING').length;
  r.pinned = false;
  sim.deactivateRegion(r);
  const cohort = cohortPop(r.cohort);
  r.lastWanted = performance.now();
  sim.onRegionData(parseRegion(regionJson.elements, rid, bbox).sim);
  const after = sim.alive.filter((p) => p.regionId === rid).length;
  const homeless = sim.alive.filter((p) => p.regionId === rid && p.homeId == null).length;
  const pairs = sim.alive.filter((p) => p.regionId === rid && p.partnerId != null).length;
  console.log(`dehydrate ${before} -> cohort ${cohort} -> hydrate ${after} (homeless ${homeless}, partnered ${pairs})`);
}

// A long-distance migration in movement mode follows the inter-city roads.
{
  const p = sim.alive.find((q) => q.lifeStage === 'ADULT' && q.homeId != null)!;
  const far = [...sim.regions.all()].filter((q) => q.homeCap > 500 && q.id !== rid).sort((a, b) => b.homeCap - a.homeCap)[0];
  const { beginMigration } = await import('../src/sim/migration');
  const { movingUnit } = await import('../src/sim/lifecycle');
  beginMigration(sim, movingUnit(sim, p), far);
  const path = p.path!;
  console.log(`migration to ${far.label}: ${path.cum.length} points, ${(path.dist / 1000).toFixed(1)} km, ${(path.total / 3600).toFixed(2)} h by road; straight line ${(Math.hypot((far.placeLng - p.x) * 68, (far.placeLat - p.y) * 111)).toFixed(1)} km`);
  sim.advance(path.total + 120);
  console.log(`  arrived: still an individual? ${sim.persons.has(p.id)}; ${far.label} cohort now ${cohortPop(far.cohort)}`);
}
