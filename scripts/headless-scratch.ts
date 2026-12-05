/**
 * Headless check of a world built from scratch (no browser, no terrain: all ground is buildable).
 *   npx tsx scripts/headless-scratch.ts [lng] [lat] [settlers] [years]
 */
import { readFileSync } from 'fs';
import { serialize } from 'v8';
import { Gazetteer } from '../src/world/gazetteer';
import { Sim } from '../src/sim/sim';
import { DAY, YEAR_DAYS } from '../src/sim/clock';
import { econStats } from '../src/sim/economy';
import { LT } from '../src/sim/land';
import type { AnyMsg } from '../src/shared/messages';

const [lngA, latA, nA, yearsA] = process.argv.slice(2);
const center: [number, number] = [Number(lngA ?? -105.08), Number(latA ?? 40.58)];
const settlers = Number(nA ?? 200);
const years = Number(yearsA ?? 60);

let renders = 0, tiles = 0;
const sim = new Sim((m: AnyMsg) => {
  if (m.type === 'toast') console.log('  toast:', m.text);
  if (m.type === 'regionRender') renders++;
  if (m.type === 'tileRender') tiles++;
});
{
  const b = readFileSync(new URL('../src/data/cities.bin', import.meta.url));
  sim.setGazetteer(new Gazetteer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
}
sim.newWorld(center, 7, 'scratch');
const land = sim.land!;
console.log(`scratch world at ${center.join(', ')} (${land.code}); gazetteer hidden: ${sim.gaz == null}`);

let t = performance.now();
sim.spawn({ lng: center[0], lat: center[1], count: settlers });
const town = land.towns[0];
const kinds = (tw: number) => {
  const n = new Array(20).fill(0);
  for (const l of land.lots.values()) if (l.town === tw) n[l.t]++;
  return Object.entries(LT).filter(([, v]) => n[v]).map(([k, v]) => `${k.toLowerCase()} ${n[v]}`).join(', ');
};
console.log(
  `founded ${town?.name}: ${land.lots.size} buildings (${kinds(0)}), ${land.ways.size} streets, ${land.totals().km.toFixed(1)} km; ` +
    `${sim.alive.length} people, housed ${sim.alive.filter((p) => p.homeId != null).length}, employed ${sim.alive.filter((p) => p.workId != null).length}; ` +
    `renders ${renders}, ${(performance.now() - t).toFixed(0)} ms`,
);
const story = sim.personInfo(sim.alive[0].id);
console.log('  founder story:', story?.story?.slice(0, 3).map((s) => s.text).join(' | '));

// A day on the map.
t = performance.now();
let commuting = 0;
for (let m = 0; m < 24 * 60; m++) {
  sim.tick(0);
  sim.advance(60);
  sim.router.process(50, (job, path) => (sim as unknown as { onRoute: (a: number, b: number, c: unknown) => void }).onRoute(job.personId, job.target, path));
  commuting = Math.max(commuting, sim.alive.filter((p) => p.state === 'COMMUTING').length);
}
const g = sim.router.graph!;
console.log(`one day: ${(performance.now() - t).toFixed(0)} ms; graph ${g.nodeCount} nodes, ${g.componentCount} components; peak commuting ${commuting}, routes ${sim.router.computed}`);

sim.beginSkip(years * YEAR_DAYS * DAY);
t = performance.now();
for (let y = 1; y <= years; y++) {
  sim.advance(YEAR_DAYS * DAY);
  land.tick();
  if (y % 10 === 0 || y === years) {
    sim.census(false);
    const e = econStats(sim, sim.alive);
    const tot = land.totals();
    const big = [...land.towns].sort((a, b) => b.pop - a.pop).slice(0, 5).map((tw) => `${tw.name} ${tw.pop} (${tw.homes}h/${tw.jobs}j/${tw.seats}s)`);
    console.log(
      `year ${sim.clock.year}: ${sim.alive.length} people in ${tot.towns} towns; ${tot.built} built + ${tot.sites} going up, ${land.ways.size} streets ${tot.km.toFixed(1)} km, ${land.fields.size} fields; ` +
        `working ${e.working}/${e.adults - e.retired}, unemp ${e.unemployed}, homeless ${e.homeless}, hungry ${e.hungry}, median wage ${Math.round(e.medianWage / 1000)}k; ${(performance.now() - t).toFixed(0)} ms`,
    );
    console.log('  biggest: ' + big.join(', '));
  }
}
console.log(`  ${land.towns[0].name}: ${kinds(0)}`);
for (const e of sim.chronicle.filter((c) => c.parts.some((x) => typeof x === 'string' && x.includes('found'))).slice(0, 8))
  console.log('  chronicle:', e.parts.map((x) => (typeof x === 'number' ? sim.reg.name(x) : x)).join(''));

// Save and load.
{
  t = performance.now();
  const saved = sim.save();
  const bytes = serialize(saved).length;
  const sim2 = new Sim(() => {});
  sim2.setGazetteer(sim.gazAll!);
  sim2.load(structuredClone(saved));
  const l2 = sim2.land!;
  let capSame = true;
  for (const r of sim.regions.all()) {
    const q = sim2.regions.get(r.id);
    if (r.capKnown && q && Math.abs(q.homeCap - r.homeCap) > 0.5) capSame = false;
  }
  console.log(
    `save ${(bytes / 1e6).toFixed(2)} MB: reloaded ${sim2.alive.length} people, ${l2.towns.length} towns, ${l2.lots.size} buildings, ${l2.ways.size} streets; caps same ${capSame}; gaz hidden ${sim2.gaz == null}; ${(performance.now() - t).toFixed(0)} ms`,
  );
}
