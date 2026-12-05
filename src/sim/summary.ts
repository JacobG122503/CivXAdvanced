/**
 * What happened during a year skip: counters kept while it runs, and the before/after report
 * shown when it ends.
 */
import type { Sim } from './sim';
import type { SkipSummaryMsg } from '../shared/messages';

export interface Tally {
  births: number;
  deaths: number;
  couples: number;
  moved: number;
  deathAgeSum: number;
  deathAgeN: number;
  oldestDeath: { name: string; age: number } | null;
  boys: Map<string, number>;
  girls: Map<string, number>;
  flows: Map<string, number>;
  before: Snapshot;
}

interface Snapshot {
  date: string;
  day: number;
  world: number;
  individuals: number;
  households: number;
  avgAge: number;
  employment: number;
  stages: number[];
  towns: Map<number, number>;
}

function snapshot(sim: Sim): Snapshot {
  sim.census(false);
  const c = sim.cen;
  const towns = new Map<number, number>();
  for (const r of sim.regions.all()) if (r.residents > 0) towns.set(r.id, r.residents);
  let households = 0;
  for (const hh of sim.households.values()) if (hh.members.size) households++;
  return {
    date: sim.clock.format(),
    day: sim.clock.day,
    world: c.n,
    individuals: c.n,
    households,
    avgAge: c.n ? c.ageSum / c.n : 0,
    employment: c.adults ? c.employed / c.adults : 0,
    stages: c.stages.slice(),
    towns,
  };
}

export function startTally(sim: Sim): Tally {
  return {
    births: 0, deaths: 0, couples: 0, moved: 0, deathAgeSum: 0, deathAgeN: 0, oldestDeath: null,
    boys: new Map(), girls: new Map(), flows: new Map(),
    before: snapshot(sim),
  };
}

const top = (m: Map<string, number>, n: number) =>
  [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));

export function summarize(sim: Sim, t: Tally): SkipSummaryMsg {
  const after = snapshot(sim);
  const b = t.before;
  const today = sim.clock.day;
  // Every grid cell is reported under its town's name (with the country when it's abroad).
  const labels = new Map<number, string>();
  const label = (id: number) => {
    let l = labels.get(id);
    if (l == null) {
      const r = sim.regions.get(id);
      l = r ? sim.label(r) : 'Countryside';
      labels.set(id, l);
    }
    return l;
  };
  const where = (id: number) => sim.where(id);

  // Towns: biggest now, with their change.
  const byTown = new Map<string, { before: number; after: number }>();
  const add = (id: number, k: 'before' | 'after', n: number) => {
    const name = label(id);
    let t = byTown.get(name);
    if (!t) byTown.set(name, (t = { before: 0, after: 0 }));
    t[k] += n;
  };
  for (const [id, n] of b.towns) add(id, 'before', n);
  for (const [id, n] of after.towns) add(id, 'after', n);
  const towns = [...byTown]
    .sort((x, y) => y[1].after - x[1].after)
    .slice(0, 10)
    .map(([name, t]) => ({ name, ...t }));

  // People worth naming.
  let oldest: { name: string; age: number } | null = null;
  let mostKids: { name: string; count: number } | null = null;
  const surnames = new Map<string, number>();
  for (const p of sim.alive) {
    const age = p.ageYears(today);
    if (!oldest || age > oldest.age) oldest = { name: p.name, age };
    const kids = sim.reg.nKids[p.id];
    if (kids && (!mostKids || kids > mostKids.count)) mostKids = { name: p.name, count: kids };
    surnames.set(p.last, (surnames.get(p.last) ?? 0) + 1);
  }
  let biggest: { name: string; size: number } | null = null;
  for (const hh of sim.households.values()) {
    if (!biggest || hh.members.size > biggest.size) {
      const m = sim.persons.get(hh.members.values().next().value!);
      if (m) biggest = { name: m.last, size: hh.members.size };
    }
  }

  const flowsByTown = new Map<string, number>();
  for (const [k, count] of t.flows) {
    const [from, to] = k.split('>').map(Number);
    if (label(from) === label(to)) continue;
    const a = where(from), z = where(to);
    const key = `${a}\u0000${z}`;
    flowsByTown.set(key, (flowsByTown.get(key) ?? 0) + count);
  }
  const flows = [...flowsByTown]
    .sort((x, y) => y[1] - x[1])
    .slice(0, 6)
    .map(([k, count]) => {
      const [from, to] = k.split('\u0000');
      return { from, to, count };
    });

  return {
    type: 'skipSummary',
    from: b.date,
    to: after.date,
    years: (today - b.day) / 365,
    world: [b.world, after.world],
    individuals: [b.individuals, after.individuals],
    households: [b.households, after.households],
    avgAge: [b.avgAge, after.avgAge],
    employment: [b.employment, after.employment],
    stages: [b.stages, after.stages],
    births: t.births,
    deaths: t.deaths,
    couples: t.couples,
    moved: t.moved,
    deathAge: t.deathAgeN ? t.deathAgeSum / t.deathAgeN : 0,
    oldestDeath: t.oldestDeath,
    oldest,
    mostKids,
    biggest,
    boys: top(t.boys, 5),
    girls: top(t.girls, 5),
    surnames: top(surnames, 5),
    towns,
    flows,
  };
}
