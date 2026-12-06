/**
 * What happened during a year skip: counters kept while it runs, and the before/after report
 * shown when it ends.
 */
import type { Sim } from './sim';
import type { PersonRef, SkipFavs, SkipSummaryMsg, TownRef } from '../shared/messages';
import { ALIVE, EV } from './registry';
import { netWorth } from './economy';

export interface Tally {
  births: number;
  deaths: number;
  couples: number;
  weddings: number;
  divorces: number;
  breakUps: number;
  moved: number;
  graduates: number;
  freshmen: number;
  promotions: number;
  layoffs: number;
  homesBought: number;
  evictions: number;
  /** The wider economy and society. */
  recessions: number;
  crashes: number;
  founded: number;
  bankrupt: number;
  elections: number;
  hospital: number;
  crimes: number;
  murders: number;
  convictions: number;
  jailed: number;
  homesBuilt: number;
  rentalsBought: number;
  feuds: number;
  refused: number;
  deathAgeSum: number;
  deathAgeN: number;
  oldestDeath: { id: number; name: string; age: number } | null;
  boys: Map<string, number>;
  girls: Map<string, number>;
  flows: Map<string, number>;
  before: Snapshot;
  /** Prices, shares and currency reforms when the skip began. */
  cpi0: number;
  stock0: number;
  reforms0: number;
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
  /** Median yearly income of adults, median net worth, homeless, degree holders (share of 25+). */
  income: number;
  wealth: number;
  homeless: number;
  degrees: number;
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
    ...moneySnapshot(sim),
  };
}

function median(a: number[]) {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  return s[s.length >> 1];
}

function moneySnapshot(sim: Sim) {
  const today = sim.clock.day;
  const inc: number[] = [], wealth: number[] = [];
  let homeless = 0, deg = 0, grown = 0;
  for (const p of sim.alive) {
    if (!p.housed && p.state !== 'MIGRATING') homeless++;
    if (p.lifeStage !== 'ADULT' && p.lifeStage !== 'RETIRED') continue;
    if (p.lastIncome > 0) inc.push(p.lastIncome);
    wealth.push(netWorth(sim, p));
    if (today - p.birthDay >= 25 * 365.2425) {
      grown++;
      if (p.edu >= 2) deg++;
    }
  }
  return { income: median(inc), wealth: median(wealth), homeless, degrees: grown ? deg / grown : 0 };
}

export function startTally(sim: Sim): Tally {
  return {
    births: 0, deaths: 0, couples: 0, weddings: 0, divorces: 0, breakUps: 0, moved: 0, deathAgeSum: 0, deathAgeN: 0, oldestDeath: null,
    graduates: 0, freshmen: 0, promotions: 0, layoffs: 0, homesBought: 0, evictions: 0,
    recessions: 0, crashes: 0, founded: 0, bankrupt: 0, elections: 0, hospital: 0, crimes: 0, murders: 0, convictions: 0, jailed: 0,
    homesBuilt: 0, rentalsBought: 0, feuds: 0, refused: 0,
    boys: new Map(), girls: new Map(), flows: new Map(),
    before: snapshot(sim),
    cpi0: sim.market.cpi, stock0: sim.market.stock, reforms0: sim.market.reforms,
  };
}

const DEGREE = ['', 'high school diploma', "bachelor's", "master's", 'doctorate'];
/** "$1,250" / "$2.4M". */
export function money(v: number): string {
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  if (a >= 1e6) return `${sign}${'$'}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  return `${sign}${'$'}${Math.round(a).toLocaleString('en-US')}`;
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
  const byTown = new Map<string, { id: number; before: number; after: number }>();
  const add = (id: number, k: 'before' | 'after', n: number) => {
    const name = label(id);
    let t = byTown.get(name);
    if (!t) byTown.set(name, (t = { id, before: 0, after: 0 }));
    t[k] += n;
  };
  for (const [id, n] of b.towns) add(id, 'before', n);
  for (const [id, n] of after.towns) add(id, 'after', n);
  const towns = [...byTown]
    .sort((x, y) => y[1].after - x[1].after)
    .slice(0, 10)
    .map(([name, t]) => ({ name, ...t }));

  // People worth naming.
  let oldest: { id: number; name: string; age: number } | null = null;
  let mostKids: { id: number; name: string; count: number } | null = null;
  const surnames = new Map<string, number>();
  for (const p of sim.alive) {
    const age = p.ageYears(today);
    if (!oldest || age > oldest.age) oldest = { id: p.id, name: p.name, age };
    const kids = sim.reg.nKids[p.id];
    if (kids && (!mostKids || kids > mostKids.count)) mostKids = { id: p.id, name: p.name, count: kids };
    surnames.set(p.last, (surnames.get(p.last) ?? 0) + 1);
  }
  let biggest: { id: number; name: string; size: number } | null = null;
  for (const hh of sim.households.values()) {
    if (!biggest || hh.members.size > biggest.size) {
      const m = sim.persons.get(hh.members.values().next().value!);
      if (m) biggest = { id: m.id, name: m.last, size: hh.members.size };
    }
  }

  const flowsByTown = new Map<string, { fromId: number; toId: number; count: number }>();
  for (const [k, count] of t.flows) {
    const [from, to] = k.split('>').map(Number);
    if (label(from) === label(to)) continue;
    const a = where(from), z = where(to);
    const key = `${a}\u0000${z}`;
    const f = flowsByTown.get(key);
    if (f) f.count += count;
    else flowsByTown.set(key, { fromId: from, toId: to, count });
  }
  const flows = [...flowsByTown]
    .sort((x, y) => y[1].count - x[1].count)
    .slice(0, 6)
    .map(([k, f]) => {
      const [from, to] = k.split('\u0000');
      return { from, to, ...f };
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
    weddings: t.weddings,
    divorces: t.divorces,
    breakUps: t.breakUps,
    moved: t.moved,
    money: {
      income: [b.income, after.income],
      wealth: [b.wealth, after.wealth],
      homeless: [b.homeless, after.homeless],
      degrees: [b.degrees, after.degrees],
      graduates: t.graduates,
      freshmen: t.freshmen,
      promotions: t.promotions,
      layoffs: t.layoffs,
      homesBought: t.homesBought,
      evictions: t.evictions,
    },
    society: {
      recessions: t.recessions, crashes: t.crashes, founded: t.founded, bankrupt: t.bankrupt, elections: t.elections,
      hospital: t.hospital, crimes: t.crimes, murders: t.murders, convictions: t.convictions, jailed: t.jailed, homesBuilt: t.homesBuilt,
      rentalsBought: t.rentalsBought, feuds: t.feuds, refused: t.refused, inflation: sim.market.cpi / t.cpi0,
      stocks: sim.market.stock / t.stock0, reforms: sim.market.reforms - t.reforms0,
    },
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
    favs: favStory(sim, b.day, label),
  };
}

/** Each favourite's skip in a few facts: partners, children, descendants, moves, work, death. */
function favStory(sim: Sim, start: number, label: (id: number) => string): SkipFavs | null {
  if (!sim.favs.size) return null;
  const reg = sim.reg;
  const town = (rid: number): TownRef | string => (sim.regions.get(rid) ? { town: label(rid), id: rid } : label(rid));
  const out: SkipFavs = { alive: [0, 0], died: 0, couples: 0, weddings: 0, splits: 0, kids: 0, grandkids: 0, later: 0, moved: 0, towns: 0, list: [] };
  const nowTowns = new Set<string>();
  const ids = [...sim.favs].filter((id) => reg.known(id) && reg.birth[id] <= start && (reg.death[id] === ALIVE || reg.death[id] >= start));
  for (const id of ids) {
    const alive = reg.death[id] === ALIVE;
    out.alive[0]++;
    if (alive) out.alive[1]++;
    else out.died++;
    const facts: (string | PersonRef | TownRef)[][] = [];
    const evs = reg.events(id);
    // Where they lived when the skip began.
    let home = reg.bornIn[id];
    for (const e of evs) if (e.kind === EV.MOVED && e.day < start) home = e.arg;
    const during = evs.filter((e) => e.day >= start);
    for (const e of during) {
      if (!reg.known(e.arg)) continue;
      if (e.kind === EV.PAIRED) {
        out.couples++;
        facts.push(['Got together with ', sim.ref(e.arg)]);
      } else if (e.kind === EV.MARRIED) {
        out.weddings++;
        facts.push(['Married ', sim.ref(e.arg)]);
      } else if (e.kind === EV.DIVORCED) {
        out.splits++;
        facts.push(['Divorced ', sim.ref(e.arg)]);
      } else if (e.kind === EV.BROKE_UP) {
        out.splits++;
        facts.push(['Split up with ', sim.ref(e.arg)]);
      }
    }
    for (const e of during) {
      if (e.kind === EV.GRADUATED && (e.arg & 7) >= 2) facts.push([`Earned a ${DEGREE[e.arg & 7]}${e.arg >>> 3 ? ` at ${reg.strings[e.arg >>> 3]}` : ''}`]);
      else if (e.kind === EV.PROMOTED) facts.push([`Promoted to ${reg.strings[e.arg]}`]);
      else if (e.kind === EV.BOUGHT_HOME) facts.push([`Bought a home for ${money(e.arg * 1000)}`]);
      else if (e.kind === EV.EVICTED) facts.push(['Evicted']);
      else if (e.kind === EV.INHERITED && reg.known(e.arg)) facts.push(['Inherited from ', sim.ref(e.arg)]);
    }
    const partner = reg.partner[id];
    if (partner > 0 && reg.known(partner) && reg.death[partner] !== ALIVE && reg.death[partner] >= start && (alive || reg.death[id] >= reg.death[partner]) && !reg.splitBy(id, partner, reg.death[partner]))
      facts.push(['Lost ', sim.ref(partner)]);
    // Children, then later generations, born during the skip.
    const kids = reg.kids(id).filter((k) => reg.birth[k] >= start);
    if (kids.length) {
      out.kids += kids.length;
      const f: (string | PersonRef)[] = [`${kids.length === 1 ? 'A child' : `${kids.length} children`}: `];
      kids.forEach((k, i) => f.push(...(i ? [', '] : []), sim.ref(k)));
      facts.push(f);
    }
    let gk = 0, later = 0;
    let frontier = reg.kids(id), depth = 2;
    const seen = new Set<number>(frontier);
    while (frontier.length) {
      const next: number[] = [];
      for (const x of frontier)
        for (const c of reg.kids(x)) {
          if (seen.has(c)) continue;
          seen.add(c);
          next.push(c);
          if (reg.birth[c] >= start) {
            if (depth === 2) gk++;
            else later++;
          }
        }
      frontier = next;
      depth++;
    }
    out.grandkids += gk;
    out.later += later;
    if (gk) facts.push([`${gk.toLocaleString('en-US')} grandchild${gk === 1 ? '' : 'ren'}`]);
    if (later) facts.push([`${later.toLocaleString('en-US')} great-grandchild${later === 1 ? '' : 'ren'} and later`]);
    // Moves between towns.
    const path: (string | TownRef)[] = [town(home)];
    let lastName = label(home);
    for (const e of during) {
      if (e.kind !== EV.MOVED || label(e.arg) === lastName) continue;
      lastName = label(e.arg);
      path.push(' → ', town(e.arg));
    }
    if (path.length > 1) {
      out.moved++;
      facts.push(['Moved ', ...path]);
    }
    const job = [...during].reverse().find((e) => e.kind === EV.JOB);
    if (job) {
      const w = reg.strings[job.arg];
      facts.push([w.startsWith('work in') ? `Works in ${w.slice(8)}` : `Works at ${w}`]);
    }
    let where: TownRef | null = null, doing = '';
    if (!alive) {
      const d = reg.diedIn[id];
      facts.push(['Died', ...(d >= 0 ? [' in ', town(d)] : [])]);
    } else {
      const p = sim.persons.get(id);
      if (p) {
        const t = town(p.regionId);
        where = typeof t === 'string' ? null : t;
        nowTowns.add(label(p.regionId));
        doing = sim.doing(p).split(' · ')[0];
      }
    }
    out.list.push({ who: sim.ref(id), facts, where, doing });
  }
  out.towns = nowTowns.size;
  // The eventful first; the dead after the living.
  out.list.sort((a, b) => Number(b.who.alive) - Number(a.who.alive) || b.facts.length - a.facts.length || a.who.name.localeCompare(b.who.name));
  return out;
}
