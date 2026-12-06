/**
 * Headless check of the simulation core, no browser needed.
 *   npx tsx scripts/headless.ts <region.json> <tile.json> [years]
 * region.json: an Overpass response for one region cell (the world starts at the middle of its nodes).
 * tile.json:   an Overpass response for the major roads + places around it.
 */
import { readFileSync } from 'fs';
import { serialize } from 'v8';
import { CONFIG } from '../src/config';
import { parseRegion, parseTile } from '../src/data/parse';
import { Grid } from '../src/shared/geo';
import { Gazetteer } from '../src/world/gazetteer';
import { usStates } from '../src/world/usStates';
import { Sim } from '../src/sim/sim';
import { DAY, YEAR_DAYS } from '../src/sim/clock';
import { MODE } from '../src/world/roadGraph';
import { FLAG } from '../src/sim/registry';
import { econStats } from '../src/sim/economy';
import { PHASE_NAMES as PHASE } from '../src/sim/market';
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
{
  const b = readFileSync(new URL('../src/data/cities.bin', import.meta.url));
  const gz = new Gazetteer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  gz.setUsStates(usStates(JSON.parse(readFileSync(new URL('../src/data/us-states.json', import.meta.url), 'utf8'))));
  sim.setGazetteer(gz);
}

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
    sim.census(false);
    let towns = 0;
    const countries = new Set<number>();
    for (const q of sim.regions.all())
      if (q.residents > 0) {
        towns++;
        countries.add(sim.countryOf(q));
      }
    const today = sim.clock.day;
    const adults = sim.alive.filter((p) => p.lifeStage === 'ADULT');
    const avgAge = sim.alive.reduce((s, p) => s + p.ageYears(today), 0) / Math.max(1, sim.alive.length);
    console.log(
      `year ${sim.clock.year}: living ${sim.alive.length} (awake ${sim.awake.length}, here ${r.residents}, homes ${r.occHomes}/${r.homeCap}, employed ${adults.filter((p) => p.workId != null || p.workPending).length}/${adults.length}, avg age ${avgAge.toFixed(1)}), ` +
        `${towns} towns in ${countries.size} countries, births/deaths last yr ${sim.lastYearBirths}/${sim.lastYearDeaths}, ever ${sim.reg.count}, gen ${sim.maxGen}, ${(performance.now() - t).toFixed(0)} ms`,
    );
    const grown = sim.alive.filter((p) => p.ageYears(today) >= 25);
    const married = grown.filter((p) => sim.reg.has(p.id, FLAG.MARRIED)).length;
    const partnered = grown.filter((p) => p.partnerId != null).length;
    const wives = grown.filter((p) => p.sex === 'F' && sim.reg.has(p.id, FLAG.MARRIED));
    const tookName = wives.filter((p) => sim.reg.birthName(p.id) !== p.last).length;
    const tl = sim.tally!;
    console.log(
      `  25+: ${((partnered / Math.max(1, grown.length)) * 100).toFixed(0)}% partnered, ${((married / Math.max(1, grown.length)) * 100).toFixed(0)}% married; wives with a new name ${tookName}/${wives.length}; ` +
        `so far ${tl.couples} couples, ${tl.weddings} weddings, ${tl.divorces} divorces, ${tl.breakUps} break-ups`,
    );
    const e = econStats(sim, sim.alive);
    const k = (v: number) => `${Math.round(v / 1000)}k`;
    console.log(
      `  money: working ${e.working}/${e.adults - e.retired} (unemp ${e.unemployed}, college ${e.studying}), median wage ${k(e.medianWage)}, income ${k(e.medianIncome)}, ` +
        `worth p10/50/90/99 ${e.wealth.filter((_, i) => i !== 1 && i !== 3).map(k).join('/')}, gini ${e.gini.toFixed(2)}, ` +
        `25+ edu ${e.edu.map((v) => ((v / Math.max(1, e.edu.reduce((a, b) => a + b, 0))) * 100).toFixed(0) + '%').join('/')}, ` +
        `homeless ${e.homeless}, hungry ${e.hungry}, poor ${e.poor}, homes own/mortgage/rent ${e.owners}/${e.mortgaged}/${e.renters}, ` +
        `grads ${tl.graduates}, evictions ${tl.evictions}, bought ${tl.homesBought}, laid off ${tl.layoffs}; food x${r.foodPrice.toFixed(2)} supply ${r.foodSupply.toFixed(2)} care ${r.healthCare.toFixed(2)}`,
    );
    console.log('  jobs: ' + e.jobs.slice(0, 8).map((j) => `${j.title} ${j.count} (${k(j.wage)})`).join(', '));
    const m = sim.market;
    let jailed = 0, rec = 0, owners = 0, landlords = 0, friends = 0, sick = 0, inv = 0;
    for (const p of sim.alive) {
      if (p.prisonUntil > sim.clock.day) jailed++;
      if (p.record) rec++;
      if (p.owns) owners++;
      if (p.homes) landlords++;
      if (p.f0 || p.f1 || p.f2 || p.f3) friends++;
      if (p.health) sick++;
      if (p.shares > 0) inv++;
    }
    const gv = [...sim.govs.values()].sort((a, b) => b.residents - a.residents)[0];
    console.log(
      `  society: ${PHASE[m.phase]} g ${(m.growth * 100).toFixed(1)}% infl ${(m.inflation * 100).toFixed(1)}% cpi ${m.cpi.toFixed(2)} stock ${m.stock.toFixed(0)}; ` +
        `biz ${sim.businesses.size} (owners ${owners}, founded ${tl.founded}, bust ${tl.bankrupt}); landlords ${landlords}; investors ${inv}; friends ${friends}/${sim.alive.length}; ` +
        `ill ${sick}, hospital ${tl.hospital}; crimes ${tl.crimes}, convicted ${tl.convictions}, jailed now ${jailed}, record ${rec}; govs ${sim.govs.size}` +
        (gv ? ` (${gv.town}: mayor ${gv.mayor ? sim.reg.name(gv.mayor) : '-'}, tax ${(gv.tax * 100).toFixed(1)}%, q ${gv.q.map((x) => x.toFixed(2)).join('/')})` : '') +
        `; price idx ${r.priceIndex.toFixed(2)}, built ${r.built}; refused ${tl.refused}`,
    );
  }
}
for (const e of sim.chronicle.slice(-12)) console.log('  chronicle:', e.parts.map((x) => (typeof x === 'number' ? sim.reg.name(x) : x)).join(''));

// Save / load round trip.
{
  t = performance.now();
  const saved = sim.save();
  const bytes = serialize(saved).length;
  const sim2 = new Sim(() => {});
  sim2.load(structuredClone(saved));
  const same = sim.alive.every((p) => sim2.persons.get(p.id)?.name === p.name);
  console.log(`save: ${(bytes / 1e6).toFixed(2)} MB, reloaded ${sim2.alive.length} people (same names: ${same}), registry ${sim2.reg.count}, ${(performance.now() - t).toFixed(0)} ms`);
}

// Unload and reload the start town: the same people come back to the same homes.
{
  sim.endSkip();
  const mine = sim.alive.filter((p) => p.regionId === rid && p.state !== 'MIGRATING');
  const homes = new Map(mine.map((p) => [p.id, p.homeId]));
  r.pinned = false;
  sim.deactivateRegion(r);
  const dormant = sim.alive.filter((p) => p.regionId === rid).length;
  r.lastWanted = performance.now();
  sim.onRegionData(parseRegion(regionJson.elements, rid, bbox).sim);
  const back = sim.alive.filter((p) => p.regionId === rid);
  const sameHome = back.filter((p) => homes.get(p.id) === p.homeId).length;
  const states = new Map<string, number>();
  for (const p of back) states.set(p.state, (states.get(p.state) ?? 0) + 1);
  console.log(`unload ${mine.length} -> dormant ${dormant} -> reload ${back.length} (same home ${sameHome}, awake ${back.filter((p) => p.aslot >= 0).length}) ${JSON.stringify(Object.fromEntries(states))}`);
}

// A long-distance migration in movement mode follows the inter-city roads.
{
  const p = sim.alive.find((q) => q.lifeStage === 'ADULT' && q.homeId != null && q.aslot >= 0)!;
  const far = [...sim.regions.all()].filter((q) => q.homeCap > 500 && q.id !== rid && q.vacancy > 10).sort((a, b) => b.homeCap - a.homeCap)[0];
  const { beginMigration } = await import('../src/sim/migration');
  const { movingUnit } = await import('../src/sim/lifecycle');
  if (p && far) {
    beginMigration(sim, movingUnit(sim, p), far);
    const path = p.path;
    if (path) {
      console.log(`migration to ${sim.label(far)}: ${path.cum.length} points, ${(path.dist / 1000).toFixed(1)} km, ${(path.total / 3600).toFixed(2)} h by road`);
      sim.advance(path.total + 120);
    } else console.log(`migration to ${sim.label(far)}: arrived directly`);
    console.log(`  arrived: living in ${sim.where(p.regionId)}, housed ${p.housed}, awake ${p.aslot >= 0}`);
  }
}

// A person's story and family tree.
{
  const p = [...sim.alive].sort((a, b) => sim.reg.gen[b.id] - sim.reg.gen[a.id])[0];
  if (p) {
    const info = sim.personInfo(p.id)!;
    console.log(`person: ${info.name}, ${info.age}, gen ${info.gen}, ${info.doing}; next: ${info.next?.text} at ${info.next?.at}; ancestors ${info.counts.ancestors} (founders ${info.counts.founders})`);
    for (const l of info.story) console.log(`  ${l.date}: ${l.text}${l.refs?.length ? ' ' + l.refs.map((x) => x.name).join(', ') : ''}`);
    const tree = sim.familyTree(p.id)!;
    console.log(`  tree: ${tree.nodes.length} people`);
  }
  const w = sim.worldStats();
  console.log(`world: ${w.living} living, ${w.ever} ever, ${w.nTowns} towns, ${w.nCountries} countries (${w.countries.map((c) => `${c.name} ${c.count}`).join(', ')})`);
  for (const rec of w.records) console.log(`  ${rec.label}: ${rec.ref?.name ?? ''} ${rec.value}`);
}
