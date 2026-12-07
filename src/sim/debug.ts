/**
 * The debug menus: everything the simulation can do to a person, a building or a town (and the
 * world economy), done on demand. `debugMenu` lists the actions with their current values;
 * `debugRun` does one and says what happened.
 */
import { SECTOR, SECTOR_NAMES, ROLE, KIND_NAMES } from '../shared/types';
import type { DebugAction, DebugMenuMsg, DebugParam } from '../shared/messages';
import { YEAR_DAYS } from './clock';
import { commitCrime, imprison, OFFENCES, sentence, victimAge } from './crime';
import { EDU, EDU_NAMES, enroll, JOBS, OWNER_JOB, promote, sellHome, startJob, stopStudy, TENURE, wageFor, econOf } from './economy';
import { AREA_NAMES, election, govOf, platform } from './gov';
import { HEALTH, ILLS } from './health';
import { birth, die, livingWithParents, marry, movingUnit, pair, setLast, split } from './lifecycle';
import { buildHomes, homeValue, PHASE_NAMES } from './market';
import { beginMigration, chooseDestination, WHY } from './migration';
import { stageFor, type Person } from './person';
import { EV, FLAG } from './registry';
import { befriend, friendCount, friendsOf, MET, unfriend } from './social';
import { TRAIT, TRAIT_NAMES } from './traits';
import { joinBusiness, openBusiness, shut } from './business';
import type { Region } from '../world/region';
import type { Sim } from './sim';

type Args = Record<string, unknown>;
type Target = 'person' | 'building' | 'town';

const num = (key: string, label: string, value: number, extra: Partial<DebugParam> = {}): DebugParam => ({ key, label, type: 'num', value, ...extra });
const sel = (key: string, label: string, options: [number | string, string][], value?: number | string): DebugParam => ({ key, label, type: 'select', options, value });
const person = (key: string, label: string, value?: number, valueLabel?: string): DebugParam => ({ key, label, type: 'person', value, valueLabel });
const act = (id: string, label: string, params?: DebugParam[], danger = false): DebugAction => ({ id, label, params, danger });

const OCC_OPTIONS = (): [number, string][] =>
  JOBS.map((j, i) => [i, `${j[0]} · ${SECTOR_NAMES[j[1]]}`] as [number, string]).sort((a, b) => a[1].localeCompare(b[1]));
const BIZ_SECTORS = [SECTOR.FARM, SECTOR.GROCERY, SECTOR.FOOD, SECTOR.RETAIL, SECTOR.OFFICE, SECTOR.INDUSTRY, SECTOR.HEALTH, SECTOR.HOTEL, SECTOR.TRANSPORT, SECTOR.CULTURE];

/** The menu for a person, building or town. */
export function debugMenu(sim: Sim, target: Target, id: number): DebugMenuMsg | null {
  if (target === 'person') return personMenu(sim, id);
  if (target === 'building') return buildingMenu(sim, id);
  return townMenu(sim, id);
}

function personMenu(sim: Sim, id: number): DebugMenuMsg | null {
  const reg = sim.reg;
  if (!reg.known(id)) return null;
  const p = sim.persons.get(id);
  const title = reg.name(id);
  if (!p) {
    return { type: 'debugMenu', target: 'person', id, title, sub: 'Died', groups: [{ name: 'Name', actions: [act('rename', 'Rename', [{ key: 'first', label: 'First', type: 'text', value: reg.firstName(id) }, { key: 'last', label: 'Last', type: 'text', value: reg.lastName(id) }])] }] };
  }
  const today = sim.clock.day;
  const age = p.ageYears(today);
  const grown = age >= 18;
  const partner = p.partnerId != null ? sim.persons.get(p.partnerId) : undefined;
  const married = reg.has(id, FLAG.MARRIED);
  const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
  const biz = p.owns ? sim.businesses.get(p.owns) : undefined;
  const inPrison = p.prisonUntil > today;
  const friends = friendsOf(sim, p);

  const life: DebugAction[] = [
    act('kill', 'Kill', [], true),
    act('age', 'Set age', [num('years', 'Years', age, { min: 0, max: 125 })]),
    act('sex', 'Set sex', [sel('sex', 'Sex', [['F', 'Female'], ['M', 'Male']], p.sex)]),
    act('rename', 'Rename', [{ key: 'first', label: 'First', type: 'text', value: p.first }, { key: 'last', label: 'Last', type: 'text', value: p.last }]),
    act('ill', 'Fall ill', [sel('ill', 'With', ILLS.map((x, i) => [i, x[0]] as [number, string]), 0), num('days', 'Days in hospital', 7, { min: 1 })]),
  ];
  if (p.sickUntil > today) life.push(act('discharge', 'Leave hospital'));
  life.push(
    act('health', 'Health', [
      { key: 'chronic', label: 'Long-term condition', type: 'bool', value: !!(p.health & HEALTH.CHRONIC) },
      { key: 'disabled', label: 'Disability', type: 'bool', value: !!(p.health & HEALTH.DISABLED) },
    ]),
    act('traits', 'Character', TRAIT_NAMES.map(([bit, name]) => ({ key: String(bit), label: name, type: 'bool', value: (p.traits & bit) !== 0 }) as DebugParam)),
    act('talent', 'Aptitude', [num('talent', '0 to 1', Math.round(p.talent * 100) / 100, { min: 0, max: 1, step: 0.01 })]),
  );

  const love: DebugAction[] = [];
  if (grown) {
    love.push(act('partner', 'Get together with', [person('with', 'Who')]));
    love.push(act('marry', partner && !married ? `Marry ${partner.name}` : 'Marry', partner && !married ? [] : [person('with', 'Who')]));
    if (partner) love.push(act('split', married ? `Divorce ${partner.name}` : `Split up with ${partner.name}`, [], true));
    const other = partner && partner.sex !== p.sex ? partner : undefined;
    love.push(act('baby', 'Have a baby', [person('with', 'With', other?.id, other?.name)]));
  }
  if (age >= 14) love.push(act('friend', 'Make friends with', [person('with', 'Who')]));
  if (friends.length) love.push(act('unfriend', 'Stop being friends', [sel('with', 'Who', friends.map((f) => [f.q.id, f.q.name] as [number, string]), friends[0].q.id)]));

  const home: DebugAction[] = [
    act('moveTown', 'Move to a town', [{ key: 'town', label: 'Town', type: 'text', value: '' }]),
    act('moveAway', 'Move away (their pick)'),
    act('moveBuilding', 'Move into a building', [{ key: 'building', label: 'Building', type: 'building' }]),
    act('moveInWith', 'Move in with', [person('with', 'Who')]),
  ];
  if (grown && livingWithParents(sim, p)) home.push(act('leaveHome', 'Move out of the family home'));
  if (hh && hh.regionId != null) {
    home.push(act('evict', 'Evict the household', [], true), act('homeless', 'Put out on the street', [], true));
    if (hh.tenure === TENURE.RENT) home.push(act('buyHome', 'Own their home outright'));
    else home.push(act('sellHome', 'Sell their home (rent instead)'));
  }

  const work: DebugAction[] = [];
  if (grown) {
    if (p.workId != null || p.workPending) work.push(act('quit', 'Quit job'), act('fire', 'Fire', [], true), act('promote', 'Promote'));
    else work.push(act('findJob', 'Find a job'));
    work.push(
      act('jobAt', 'Work at a building', [{ key: 'building', label: 'Building', type: 'building' }]),
      act('occ', 'Set job title', [sel('occ', 'Job', OCC_OPTIONS(), p.occ >= 0 ? p.occ : 0)]),
      act('wage', 'Set pay', [num('wage', 'A year', Math.round(p.wage), { min: 0 })]),
      act('exp', 'Set experience', [num('exp', 'Years', p.exp, { min: 0 })]),
    );
    if (p.study) work.push(act('graduate', 'Graduate now'), act('dropOut', 'Drop out', [], true));
    else work.push(act('study', 'Start a degree', [sel('level', 'Degree', [[EDU.BACHELOR, EDU_NAMES[EDU.BACHELOR]], [EDU.MASTER, EDU_NAMES[EDU.MASTER]], [EDU.DOCTORATE, EDU_NAMES[EDU.DOCTORATE]]], Math.min(EDU.DOCTORATE, Math.max(EDU.BACHELOR, p.edu + 1)))]));
    work.push(act('edu', 'Set education', [sel('edu', 'Level', EDU_NAMES.map((n, i) => [i, n] as [number, string]), p.edu)]));
    if (biz && !biz.closed) work.push(act('closeBiz', `Close ${biz.name}`, [], true));
    else work.push(act('openBiz', 'Open a business', [sel('sector', 'Trade', BIZ_SECTORS.map((s) => [s, SECTOR_NAMES[s]] as [number, string]), SECTOR.FOOD)]));
  }

  const money: DebugAction[] = [
    act('cash', 'Set savings', [num('cash', '$', Math.round(p.cash))]),
    act('give', 'Give money', [num('amount', '$', 10000)]),
    act('loan', 'Set student loan', [num('loan', '$', Math.round(p.loan), { min: 0 })]),
    act('shares', 'Set shares', [num('value', '$', Math.round(p.shares * sim.market.stock), { min: 0 })]),
  ];

  const law: DebugAction[] = [];
  if (age >= 14) {
    law.push(act('crime', 'Commit a crime', [
      sel('offence', 'Crime', OFFENCES.map((n, i) => [i, n[0].toUpperCase() + n.slice(1)] as [number, string]), OFFENCES.indexOf('theft')),
      person('victim', 'Victim (14+, some 18+)'),
      sel('outcome', 'Police', [['real', 'As likely as in life'], ['caught', 'Caught'], ['free', 'Gets away']], 'real'),
    ]));
    if (inPrison) law.push(act('release', 'Release from prison'));
    else law.push(act('prison', 'Send to prison', [num('months', 'Months', 12, { min: 1 })]));
    law.push(act('record', 'Set convictions', [num('record', 'Count', p.record, { min: 0 })]));
  }
  if (age >= 18) law.push(act('mayor', 'Make mayor of their town'));

  const sub = `${age} · ${sim.where(p.regionId)}`;
  return {
    type: 'debugMenu', target: 'person', id, title, sub,
    groups: [
      { name: 'Life', actions: life },
      { name: 'Love & family', actions: love },
      { name: 'Home', actions: home },
      { name: 'Work & school', actions: work },
      { name: 'Money', actions: money },
      { name: 'Law & office', actions: law },
    ].filter((g) => g.actions.length),
  };
}

function buildingMenu(sim: Sim, id: number): DebugMenuMsg | null {
  const b = sim.buildings.get(id);
  if (!b) return null;
  const bizId = sim.bizByBuilding.get(id);
  const biz = bizId ? sim.businesses.get(bizId) : undefined;
  const groups = [
    {
      name: 'Building',
      actions: [
        act('kind', 'Set type', [sel('kind', 'Type', KIND_NAMES.map((n, k) => [k, n] as [number, string]), b.kind)]),
        act('homes', 'Add homes', [num('n', 'Homes', 10, { min: 1 })]),
        act('remove', 'Remove', [], true),
      ],
    },
    {
      name: 'People',
      actions: [
        act('spawn', 'Spawn people here', [num('count', 'How many', 1, { min: 1 }), num('age', 'Age (blank = any)', NaN, { min: 0, max: 120 }), sel('sex', 'Sex', [['', 'Either'], ['F', 'Female'], ['M', 'Male']], '')]),
        act('moveIn', 'Move someone in', [person('who', 'Who')]),
        act('hire', 'Hire someone here', [person('who', 'Who')]),
        ...(b.households.size ? [act('evictAll', 'Evict everyone', [], true)] : []),
        ...(b.workers.size ? [act('fireAll', 'Fire everyone', [], true)] : []),
        ...(b.students.size ? [act('expel', 'Send all pupils away', [], true)] : []),
      ],
    },
    {
      name: 'Business',
      actions: biz && !biz.closed
        ? [act('closeBiz', `Close ${biz.name}`, [], true), act('bizCash', 'Set its money', [num('cash', '$', Math.round(biz.cash))])]
        : [act('openBiz', 'Open a business here', [person('owner', 'Owner'), sel('sector', 'Trade', BIZ_SECTORS.map((s) => [s, SECTOR_NAMES[s]] as [number, string]), b.sector && BIZ_SECTORS.includes(b.sector as never) ? b.sector : SECTOR.RETAIL)])],
    },
  ];
  return { type: 'debugMenu', target: 'building', id, title: b.name ?? KIND_NAMES[b.kind], sub: sim.where(b.regionId), groups };
}

function townMenu(sim: Sim, id: number): DebugMenuMsg | null {
  const r = sim.regions.get(id);
  if (!r) return null;
  const g = r.residents > 0 || r.placePop > 0 ? govOf(sim, r) : undefined;
  const m = sim.market;
  const groups: DebugMenuMsg['groups'] = [
    {
      name: 'People',
      actions: [
        act('families', 'Move in families', [num('n', 'People', 50, { min: 1 })]),
        act('spawn', 'Spawn people', [num('count', 'How many', 10, { min: 1 }), num('age', 'Age (blank = any)', NaN, { min: 0, max: 120 })]),
        act('homes', 'Build homes', [num('n', 'Homes', 100, { min: 1 })]),
        act('crimes', 'Crime wave', [sel('offence', 'Crime', [[-1, 'Any'], ...OFFENCES.map((n, i) => [i, n[0].toUpperCase() + n.slice(1)] as [number, string])], -1), num('n', 'How many', 20, { min: 1 })]),
        act('illness', 'Outbreak', [sel('ill', 'Illness', ILLS.map((x, i) => [i, x[0]] as [number, string]), 0), num('n', 'People', 20, { min: 1 })]),
      ],
    },
  ];
  if (g) {
    const mayor = g.mayor ? sim.persons.get(g.mayor) : undefined;
    groups.push({
      name: 'Government',
      actions: [
        act('election', 'Hold an election now'),
        act('mayor', 'Set mayor', [person('who', 'Who', mayor?.id, mayor?.name)]),
        act('tax', 'Set local tax', [num('pct', '% of income', Math.round(g.tax * 1000) / 10, { min: 0, max: 100, step: 0.1 })]),
        act('budget', 'Set budget', AREA_NAMES.map((n, i) => num(String(i), `${n} %`, Math.round(g.spend[i] * 100), { min: 0 }))),
        act('treasury', 'Set treasury', [num('cash', '$', Math.round(g.treasury))]),
      ],
    });
  }
  const L = sim.limit;
  const here = { town: sim.label(r), state: sim.stateName(r), country: sim.countryName(r) };
  const kinds: [string, string][] = [['none', 'Off'], ['town', here.town]];
  if (here.state) kinds.push(['state', here.state]);
  if (here.country) kinds.push(['country', here.country]);
  // A limit set from another town stays unless changed here.
  const elsewhere = !!L && !sim.inLimit(r);
  if (elsewhere) kinds.push(['keep', L!.label]);
  groups.push({
    name: 'World limits',
    actions: [act('limit', 'Keep people in an area', [sel('kind', 'Area', kinds, !L ? 'none' : elsewhere ? 'keep' : L.kind)])],
  });
  groups.push({
    name: 'World economy',
    actions: [
      act('phase', 'Set the economy', [sel('phase', 'To', PHASE_NAMES.map((n, i) => [i, n] as [number, string]), m.phase)]),
      act('crash', 'Stock market crash', [num('pct', 'Shares lose %', 35, { min: 1, max: 99 })], true),
      act('inflation', 'Set inflation', [num('pct', '% a year', Math.round(m.inflation * 1000) / 10, { step: 0.1 })]),
    ],
  });
  return { type: 'debugMenu', target: 'town', id, title: sim.label(r) || 'Here', sub: sim.where(r.id), groups };
}

// =====================================================================
// Doing it
// =====================================================================

/** Do one action; returns what happened, or an error (starting with "!"). */
export function debugRun(sim: Sim, target: Target, id: number, action: string, args: Args): string {
  try {
    const out = target === 'person' ? runPerson(sim, id, action, args) : target === 'building' ? runBuilding(sim, id, action, args) : runTown(sim, id, action, args);
    sim.singlesStale = true;
    sim.census(false);
    return out;
  } catch (e) {
    if (!(e instanceof Refused)) console.error(e);
    return `!${(e as Error).message}`;
  }
}

const n = (v: unknown, d = 0) => (v === '' || v == null || !Number.isFinite(+v) ? d : +v);
/** Something that can't be done (said to the player, not a bug). */
class Refused extends Error {}
const fail = (msg: string): never => {
  throw new Refused(msg);
};

function other(sim: Sim, v: unknown, what = 'Pick someone'): Person {
  const q = sim.persons.get(n(v, -1));
  if (!q) fail(v ? 'They have died' : what);
  return q!;
}

/** Whoever moves with p, and p's household (if any). */
const hhOf = (sim: Sim, p: Person) => (p.householdId != null ? sim.households.get(p.householdId) : undefined);

function runPerson(sim: Sim, id: number, action: string, a: Args): string {
  const reg = sim.reg, today = sim.clock.day;
  if (action === 'rename') {
    const first = String(a.first ?? '').trim(), last = String(a.last ?? '').trim();
    if (!first || !last) fail('A name, please');
    const p = sim.persons.get(id);
    if (p) {
      if (last !== p.last) setLast(sim, p, last);
      p.first = first;
    }
    reg.rename(id, first, last);
    return `Now ${first} ${last}`;
  }
  const p = sim.persons.get(id);
  if (!p) fail('They have died');
  const me = p!;
  const age = me.ageYears(today);
  const name = me.name;
  switch (action) {
    case 'kill':
      if (sim.followId === id) sim.followId = null;
      die(sim, me);
      return `${name} died`;
    case 'age': {
      const years = Math.max(0, Math.min(125, n(a.years, age)));
      if (years < 18 && me.partnerId != null) fail('They have a partner');
      const day = today - Math.round(years * YEAR_DAYS) - (Math.round(today - me.birthDay) % Math.round(YEAR_DAYS));
      me.birthDay = day;
      reg.birth[id] = day;
      me.lifeStage = stageFor(years);
      if (years < 18) {
        if (me.study) stopStudy(sim, me);
        if (me.workId != null) sim.setJob(me, null);
        me.workPending = false;
        me.biz = 0;
      }
      sim.ensureAssignments(me);
      return `${name} is ${years}`;
    }
    case 'sex': {
      const sex = a.sex === 'M' ? 'M' : 'F';
      if (sex === me.sex) return 'No change';
      if (me.partnerId != null) fail('They have a partner');
      me.sex = sex;
      reg.set(id, FLAG.FEMALE, sex === 'F');
      return `${name} is ${sex === 'F' ? 'female' : 'male'}`;
    }
    case 'ill': {
      const ill = ILLS[n(a.ill)] ?? ILLS[0];
      const days = Math.max(1, Math.round(n(a.days, ill[3])));
      me.sickUntil = Math.max(me.sickUntil, today + days);
      reg.event(id, today, EV.ILL, reg.str(`${ill[0]}, ${days} day${days === 1 ? '' : 's'} in hospital`));
      if (sim.tally) sim.tally.hospital++;
      return `${name} is in hospital with ${ill[0]}`;
    }
    case 'discharge':
      me.sickUntil = today;
      return `${name} is out of hospital`;
    case 'health': {
      const wasDisabled = !!(me.health & HEALTH.DISABLED);
      me.health = (a.chronic ? HEALTH.CHRONIC : 0) | (a.disabled ? HEALTH.DISABLED : 0);
      if (a.disabled && !wasDisabled) {
        reg.event(id, today, EV.DISABLED, 0);
        if (me.workId != null) sim.setJob(me, null);
        me.workPending = false;
        me.biz = 0;
      }
      return 'Done';
    }
    case 'traits': {
      let t = TRAIT.SET;
      for (const [bit] of TRAIT_NAMES) if (a[String(bit)]) t |= bit;
      me.traits = t;
      return 'Done';
    }
    case 'talent':
      me.talent = Math.max(0, Math.min(1, n(a.talent, me.talent)));
      return 'Done';
    case 'partner':
    case 'marry': {
      if (age < 18) fail('Too young');
      const q = action === 'marry' && !a.with && me.partnerId != null ? other(sim, me.partnerId) : other(sim, a.with);
      if (q === me) fail('Pick someone else');
      if (q.ageYears(today) < 18) fail(`${q.name} is too young`);
      if (reg.related(id, q.id)) fail('They are family');
      if (me.partnerId !== q.id) {
        for (const x of [me, q]) {
          const y = x.partnerId != null ? sim.persons.get(x.partnerId) : undefined;
          if (y) split(sim, x, y, reg.has(x.id, FLAG.MARRIED), x.householdId === y.householdId);
        }
        pair(sim, me, q);
      }
      if (action === 'partner') return `${name} and ${q.name} are together`;
      if (reg.has(id, FLAG.MARRIED)) return 'Already married';
      const wife = me.sex === 'F' ? me : q, husband = wife === me ? q : me;
      marry(sim, wife, husband);
      return `${name} married ${q.name}`;
    }
    case 'split': {
      const q = other(sim, me.partnerId, 'No partner');
      const married = reg.has(id, FLAG.MARRIED);
      split(sim, me, q, married, me.householdId === q.householdId);
      return married ? 'Divorced' : 'Split up';
    }
    case 'baby': {
      const q = a.with ? other(sim, a.with) : me.partnerId != null ? other(sim, me.partnerId) : fail('Pick the other parent');
      if (q.sex === me.sex) fail('Takes a mother and a father');
      const mother = me.sex === 'F' ? me : q, father = mother === me ? q : me;
      if (mother.ageYears(today) < 18 || father.ageYears(today) < 18) fail('Too young');
      if (mother.ageYears(today) > 60) fail('Too old to have a baby');
      if (mother.householdId == null || !sim.households.get(mother.householdId)) fail('The mother has no household');
      birth(sim, mother, father);
      return `${mother.name} had a baby`;
    }
    case 'friend': {
      const q = other(sim, a.with);
      if (q === me) fail('Pick someone else');
      if (q.ageYears(today) < 14) fail(`${q.name} is too young`);
      // Four friends each at most: the newest makes room.
      for (const x of [me, q]) if (friendCount(x) >= 4) {
        const last = friendsOf(sim, x).pop();
        if (last) {
          unfriend(x, last.q.id);
          unfriend(last.q, x.id);
        }
      }
      befriend(me, q, MET.TOWN);
      return `${name} and ${q.name} are friends`;
    }
    case 'unfriend': {
      const q = other(sim, a.with);
      unfriend(me, q.id);
      unfriend(q, id);
      return 'Done';
    }
    case 'moveTown': {
      const to = townNamed(sim, String(a.town ?? ''));
      if (!to) fail('No town by that name');
      if (to!.id === me.regionId) fail('They live there');
      if (me.state === 'MIGRATING') fail('Already moving');
      sim.forceMove = true;
      try {
        beginMigration(sim, movingUnit(sim, me), to!, undefined, 0, WHY.FRESH);
      } finally {
        sim.forceMove = false;
      }
      return `${name} is moving to ${sim.where(to!.id)}`;
    }
    case 'moveAway': {
      const from = sim.regions.get(me.regionId);
      if (!from) fail('Nowhere to move from');
      if (me.state === 'MIGRATING') fail('Already moving');
      const unit = movingUnit(sim, me);
      const to = chooseDestination(sim, from!, unit, true, WHY.FRESH);
      if (!to) fail('Nowhere to go');
      beginMigration(sim, unit, to!, undefined, 0, WHY.FRESH);
      return `${name} is moving to ${sim.where(to!.id)}`;
    }
    case 'moveBuilding': {
      const b = sim.buildings.get(n(a.building, NaN));
      if (!b) fail('Pick a building');
      if (!b!.has(ROLE.HOME)) fail('Nobody can live there');
      const hh = hhOf(sim, me);
      if (hh && hh.homeId === b!.id) fail('They live there');
      const unit = movingUnit(sim, me);
      if (b!.homesFree <= 0) b!.homeCap++;
      sim.moveUnitToHome(unit, b!.id);
      if (b!.regionId !== (hh?.regionId ?? -1)) for (const m of unit) reg.event(m.id, today, EV.MOVED, b!.regionId);
      return `${name} lives at ${sim.buildingLabel(b!.id)}`;
    }
    case 'moveInWith': {
      const q = other(sim, a.with);
      const hq = hhOf(sim, q);
      if (q === me || !hq) fail('They have no home to move into');
      if (hq!.id === me.householdId) fail('They already live together');
      const from = me.regionId;
      for (const m of movingUnit(sim, me)) {
        sim.moveToHousehold(m, hq!);
        if (hq!.regionId != null && hq!.regionId !== from) reg.event(m.id, today, EV.MOVED, hq!.regionId);
      }
      return `${name} moved in with ${q.name}`;
    }
    case 'leaveHome': {
      const unit = movingUnit(sim, me);
      if (me.aslot >= 0) {
        const home = sim.findHome(sim.homePos(me), 20000);
        if (!home) fail('No free home nearby');
        sim.moveUnitToHome(unit, home!.id);
      } else sim.moveUnitToRegion(unit, me.regionId);
      for (const m of unit) reg.event(m.id, today, EV.LEFT_HOME, m.regionId);
      return `${name} moved out`;
    }
    case 'evict': {
      const hh = hhOf(sim, me);
      if (!hh) fail('No household');
      sim.evict(hh!);
      return 'Evicted';
    }
    case 'homeless': {
      const hh = hhOf(sim, me);
      if (!hh) fail('No household');
      const unit = movingUnit(sim, me);
      // Just them (and who moves with them): a new household, with nowhere to live.
      const out = sim.newHousehold();
      for (const m of unit) sim.moveToHousehold(m, out);
      sim.placeHousehold(out, null, null);
      return `${name} is homeless`;
    }
    case 'buyHome': {
      const hh = hhOf(sim, me);
      if (!hh || hh.regionId == null) fail('No home');
      hh!.tenure = TENURE.OWNED;
      hh!.mortgage = 0;
      hh!.price = homeValue(sim, hh!);
      hh!.landlord = 0;
      reg.event(id, today, EV.BOUGHT_HOME, Math.round(hh!.price / 1000));
      return 'They own their home';
    }
    case 'sellHome': {
      const hh = hhOf(sim, me);
      if (!hh) fail('No home');
      sellHome(sim, hh!);
      return 'Sold; they rent now';
    }
    case 'quit':
    case 'fire': {
      if (me.workId == null && !me.workPending) fail('No job');
      if (action === 'quit') reg.event(id, today, EV.QUIT, 0);
      else reg.event(id, today, EV.LAID_OFF, reg.str('fired'));
      sim.setJob(me, null);
      me.workPending = false;
      me.biz = 0;
      me.searchCooldown = today + 60;
      return action === 'quit' ? `${name} quit` : `${name} was fired`;
    }
    case 'findJob': {
      if (age < 18) fail('Too young');
      if (me.study) stopStudy(sim, me);
      if (me.aslot >= 0) {
        const pos = sim.homePos(me);
        const j = sim.findJob(pos[0], pos[1]);
        if (!j) fail('No openings nearby');
        return hire(sim, me, j!.id);
      }
      me.workPending = true;
      startJob(sim, me, -1);
      joinBusiness(sim, me);
      reg.event(id, today, EV.JOB, reg.str(sim.jobLabel(me, `work in ${sim.label(sim.regions.get(me.regionId)!)}`)));
      return `${name} found work`;
    }
    case 'jobAt': {
      const b = sim.buildings.get(n(a.building, NaN));
      if (!b) fail('Pick a building');
      if (!b!.has(ROLE.WORK)) fail('Nobody works there');
      if (me.study) stopStudy(sim, me);
      return hire(sim, me, b!.id);
    }
    case 'promote':
      if (!promote(sim, me)) fail('Already at the top');
      return `${name} is now ${JOBS[me.occ][0].toLowerCase()}`;
    case 'occ': {
      const occ = n(a.occ, -1);
      if (!JOBS[occ]) fail('Pick a job');
      me.occ = occ;
      me.wage = wageFor(sim, me, occ, econOf(sim, sim.regions.get(me.regionId)));
      if (me.wage > me.peak) me.peak = me.wage;
      return `${name} is ${JOBS[occ][0].toLowerCase()}`;
    }
    case 'wage':
      me.wage = Math.max(0, n(a.wage, me.wage));
      if (me.wage > me.peak) me.peak = me.wage;
      return 'Done';
    case 'exp':
      me.exp = Math.max(0, Math.round(n(a.exp, me.exp)));
      return 'Done';
    case 'study': {
      if (age < 18) fail('Too young');
      const level = Math.max(EDU.BACHELOR, Math.min(EDU.DOCTORATE, n(a.level, EDU.BACHELOR)));
      me.edu = Math.max(me.edu, level - 1);
      enroll(sim, me, level);
      return `${name} started a ${EDU_NAMES[level].toLowerCase()}`;
    }
    case 'graduate': {
      if (!me.study) fail('Not studying');
      me.edu = me.study;
      reg.event(id, today, EV.GRADUATED, me.study | (me.studyAt << 3));
      if (sim.tally) sim.tally.graduates++;
      stopStudy(sim, me);
      sim.onGraduated(me);
      return `${name} graduated`;
    }
    case 'dropOut':
      if (!me.study) fail('Not studying');
      reg.event(id, today, EV.DROPPED_OUT, me.study | (me.studyAt << 3));
      stopStudy(sim, me);
      return `${name} dropped out`;
    case 'edu':
      me.edu = Math.max(0, Math.min(EDU.DOCTORATE, n(a.edu, me.edu)));
      return 'Done';
    case 'openBiz': {
      const sector = n(a.sector, SECTOR.FOOD);
      return found(sim, me, sector, null);
    }
    case 'closeBiz': {
      const b = me.owns ? sim.businesses.get(me.owns) : undefined;
      if (!b) fail('No business');
      reg.event(id, today, EV.BANKRUPT, reg.str(b!.name));
      shut(sim, b!);
      return `${b!.name} closed`;
    }
    case 'cash':
      me.cash = n(a.cash, me.cash);
      return 'Done';
    case 'give':
      me.cash += n(a.amount);
      return 'Done';
    case 'loan':
      me.loan = Math.max(0, n(a.loan, me.loan));
      return 'Done';
    case 'shares':
      me.shares = Math.max(0, n(a.value)) / sim.market.stock;
      return 'Done';
    case 'crime': {
      const i = n(a.offence, -1);
      if (!OFFENCES[i]) fail('Pick a crime');
      if (age < 14) fail('Too young');
      let victim: Person | undefined;
      if (a.victim) {
        victim = other(sim, a.victim);
        if (victim === me) fail('Pick someone else');
        const min = victimAge(i);
        if (!min) fail('That crime has no victim');
        if (victim.ageYears(today) < min) fail(`The victim must be ${min} or older`);
      }
      return commitCrime(sim, me, i, victim, a.outcome === 'caught' ? true : a.outcome === 'free' ? false : undefined);
    }
    case 'prison': {
      const months = Math.max(1, Math.round(n(a.months, 12)));
      imprison(sim, me, months, sentence(months), 'a crime');
      return `${name} is in prison`;
    }
    case 'release':
      me.prisonUntil = today;
      return `${name} will be out today`;
    case 'record':
      me.record = Math.max(0, Math.round(n(a.record, me.record)));
      return 'Done';
    case 'mayor': {
      const r = sim.regions.get(me.regionId);
      if (!r) fail('No town');
      makeMayor(sim, r!, me);
      return `${name} is mayor of ${sim.label(r!)}`;
    }
  }
  return fail('Unknown action');
}

/** Hired at a building now (over its usual number if need be). */
function hire(sim: Sim, p: Person, bid: number): string {
  const b = sim.buildings.get(bid)!;
  if (b.jobsFree <= 0) b.jobCap++;
  sim.setJob(p, null);
  p.workPending = false;
  p.biz = 0;
  sim.setJob(p, bid);
  p.unemployedMonths = 0;
  startJob(sim, p, b.sector);
  joinBusiness(sim, p);
  sim.reg.event(p.id, sim.clock.day, EV.JOB, sim.reg.str(sim.jobLabel(p, sim.buildingLabel(bid))));
  return `${p.name} works at ${sim.buildingLabel(bid)}`;
}

/** Someone starts a business, as in business.ts (paying the usual start-up cost if they have it). */
function found(sim: Sim, p: Person, sector: number, building: number | null): string {
  if (p.ageYears(sim.clock.day) < 18) fail('Too young');
  if (p.owns) {
    const old = sim.businesses.get(p.owns);
    if (old && !old.closed) fail(`Already owns ${old.name}`);
  }
  if (p.study) stopStudy(sim, p);
  const r = sim.regions.get(building != null ? sim.buildings.get(building)!.regionId : p.regionId);
  const e = econOf(sim, r);
  const cost = Math.min(Math.max(0, p.cash), 30000 * e.cost);
  p.cash -= cost;
  const biz = openBusiness(sim, p, sector, r ? r.id : p.regionId, building, cost);
  sim.setJob(p, null);
  p.workPending = false;
  if (building != null) {
    const b = sim.buildings.get(building)!;
    if (b.jobsFree <= 0) b.jobCap++;
    sim.setJob(p, building);
  } else p.workPending = true;
  p.occ = OWNER_JOB[sector] ?? OWNER_JOB[SECTOR.OFFICE];
  p.wage = Math.round(wageFor(sim, p, p.occ, e) * 0.7);
  p.raiseDay = sim.clock.day;
  p.unemployedMonths = 0;
  p.biz = biz.id;
  biz.staff = 1;
  sim.reg.event(p.id, sim.clock.day, EV.FOUNDED, sim.reg.str(biz.name));
  if (sim.tally) sim.tally.founded++;
  return `${p.name} opened ${biz.name}`;
}

function makeMayor(sim: Sim, r: Region, p: Person) {
  const g = govOf(sim, r);
  if (g.mayor === p.id) return;
  if (g.mayor) {
    g.past.push(g.mayor);
    if (g.past.length > 30) g.past.shift();
  }
  g.mayor = p.id;
  g.since = sim.clock.day;
  g.terms = 1;
  g.next = sim.clock.day + 4 * YEAR_DAYS;
  platform(sim, g, p);
  sim.reg.event(p.id, sim.clock.day, EV.ELECTED, sim.reg.str(g.town));
}

/** The best-known town of that name ("Springfield", "Springfield, Illinois"), as a region. */
function townNamed(sim: Sim, q: string): Region | null {
  const g = sim.gaz;
  const [name, ...rest] = q.split(',').map((s) => s.trim().toLowerCase());
  if (!g || !name) return null;
  const hint = rest.join(' ');
  let best = -1;
  for (let i = 0; i < g.names.length; i++) {
    if (g.names[i].toLowerCase() !== name) continue;
    if (hint) {
      const st = (g.state[i] === 0xffff ? '' : g.stateNames[g.state[i]] ?? '').toLowerCase(), c = g.countryName(g.country[i]).toLowerCase();
      if (!st.includes(hint) && !c.includes(hint) && !hint.includes(st || '\u0000') && !hint.includes(c || '\u0000')) continue;
    }
    if (best < 0 || g.pop[i] > g.pop[best]) best = i;
  }
  return best >= 0 ? sim.cityRegion(best) : null;
}

function runBuilding(sim: Sim, id: number, action: string, a: Args): string {
  const b = sim.buildings.get(id);
  if (!b) fail('Gone');
  const bl = b!;
  const today = sim.clock.day;
  switch (action) {
    case 'homes': {
      const k = Math.max(1, Math.round(n(a.n, 1)));
      bl.homeCap += k;
      const r = sim.regions.get(bl.regionId);
      if (r) {
        r.homeCap += k;
        r.built += k;
      }
      sim.touchFree(bl);
      return `${k} more home${k === 1 ? '' : 's'}`;
    }
    case 'spawn': {
      const age = n(a.age, NaN);
      sim.spawn({ lng: bl.pos[0], lat: bl.pos[1], buildingId: id, count: Math.max(1, Math.round(n(a.count, 1))), age: Number.isFinite(age) ? age : undefined, sex: a.sex === 'F' || a.sex === 'M' ? a.sex : undefined });
      return 'Spawned';
    }
    case 'moveIn': {
      const p = other(sim, a.who);
      return runPerson(sim, p.id, 'moveBuilding', { building: id });
    }
    case 'hire': {
      const p = other(sim, a.who);
      return runPerson(sim, p.id, 'jobAt', { building: id });
    }
    case 'evictAll': {
      let k = 0;
      for (const hid of [...bl.households]) {
        const hh = sim.households.get(hid);
        if (hh) (sim.evict(hh), k++);
      }
      return `${k} household${k === 1 ? '' : 's'} evicted`;
    }
    case 'fireAll': {
      let k = 0;
      for (const pid of [...bl.workers]) {
        const p = sim.persons.get(pid);
        if (!p) continue;
        sim.reg.event(pid, today, EV.LAID_OFF, sim.reg.str('fired'));
        sim.setJob(p, null);
        p.workPending = false;
        p.biz = 0;
        p.searchCooldown = today + 60;
        k++;
      }
      return `${k} fired`;
    }
    case 'expel': {
      const k = bl.students.size;
      for (const pid of [...bl.students]) {
        const p = sim.persons.get(pid);
        if (p) {
          sim.setSchool(p, null);
          p.searchCooldown = today + 30;
        }
      }
      return `${k} pupil${k === 1 ? '' : 's'} sent away`;
    }
    case 'openBiz': {
      const p = other(sim, a.owner, 'Pick the owner');
      if (!bl.has(ROLE.WORK)) fail('Not a workplace');
      if (sim.bizByBuilding.has(id)) fail('There is a business here');
      return found(sim, p, n(a.sector, SECTOR.RETAIL), id);
    }
    case 'closeBiz': {
      const z = sim.businesses.get(sim.bizByBuilding.get(id) ?? 0);
      if (!z) fail('No business here');
      const o = z!.owner ? sim.persons.get(z!.owner) : undefined;
      if (o) sim.reg.event(o.id, today, EV.BANKRUPT, sim.reg.str(z!.name));
      shut(sim, z!);
      return `${z!.name} closed`;
    }
    case 'bizCash': {
      const z = sim.businesses.get(sim.bizByBuilding.get(id) ?? 0);
      if (!z) fail('No business here');
      z!.cash = n(a.cash, z!.cash);
      return 'Done';
    }
  }
  return fail('Unknown action');
}

function runTown(sim: Sim, id: number, action: string, a: Args): string {
  const r = sim.regions.get(id);
  if (!r) fail('Gone');
  const rr = r!;
  const at: [number, number] = rr.placePop > 0 ? [rr.placeLng, rr.placeLat] : rr.center;
  const m = sim.market;
  switch (action) {
    case 'families':
      if (!rr.detail) fail('Zoom in until the town has loaded');
      sim.seedPeople({ n: Math.max(1, Math.round(n(a.n, 10))), lng: at[0], lat: at[1] });
      return 'Moved in';
    case 'spawn': {
      const age = n(a.age, NaN);
      sim.spawn({ lng: at[0], lat: at[1], count: Math.max(1, Math.round(n(a.count, 1))), age: Number.isFinite(age) ? age : undefined });
      return 'Spawned';
    }
    case 'homes': {
      const k = Math.max(1, Math.round(n(a.n, 1)));
      buildHomes(sim, rr, k);
      return `${k} homes built`;
    }
    case 'crimes': {
      const list = (sim.localsIn(rr.id) ?? []).filter((p) => p.slot >= 0 && p.ageYears(sim.clock.day) >= 18 && p.prisonUntil <= sim.clock.day);
      if (!list.length) fail('Nobody lives here');
      const k = Math.max(1, Math.round(n(a.n, 1)));
      const pick = n(a.offence, -1);
      let done = 0;
      for (let t = 0; t < k * 3 && done < k; t++) {
        const p = list[sim.rng.int(list.length)];
        if (p.slot < 0) continue;
        const i = pick >= 0 ? pick : sim.rng.int(OFFENCES.length);
        if (!commitCrime(sim, p, i).startsWith('Nobody')) done++;
      }
      return `${done} crime${done === 1 ? '' : 's'}`;
    }
    case 'illness': {
      const list = sim.localsIn(rr.id) ?? [];
      if (!list.length) fail('Nobody lives here');
      const k = Math.min(list.length, Math.max(1, Math.round(n(a.n, 1))));
      const ill = n(a.ill, 0);
      const seen = new Set<number>();
      for (let t = 0; t < k * 4 && seen.size < k; t++) {
        const p = list[sim.rng.int(list.length)];
        if (p.slot < 0 || seen.has(p.id)) continue;
        seen.add(p.id);
        runPerson(sim, p.id, 'ill', { ill, days: ILLS[ill]?.[3] });
      }
      return `${seen.size} fell ill`;
    }
    case 'election': {
      const g = govOf(sim, rr);
      const was = g.mayor;
      election(sim, g);
      const now = g.mayor ? sim.persons.get(g.mayor) : undefined;
      if (!now) fail('Not enough people to hold one');
      return now!.id === was ? `${now!.name} re-elected` : `${now!.name} elected`;
    }
    case 'mayor': {
      const p = other(sim, a.who);
      makeMayor(sim, rr, p);
      return `${p.name} is mayor`;
    }
    case 'tax': {
      const g = govOf(sim, rr);
      g.tax = Math.max(0, Math.min(1, n(a.pct, g.tax * 100) / 100));
      return 'Done';
    }
    case 'budget': {
      const g = govOf(sim, rr);
      const s = AREA_NAMES.map((_, i) => Math.max(0, n(a[String(i)], g.spend[i] * 100)));
      const sum = s.reduce((x, y) => x + y, 0);
      if (!(sum > 0)) fail('Some of it must go somewhere');
      g.spend = s.map((v) => v / sum);
      return 'Done';
    }
    case 'treasury': {
      const g = govOf(sim, rr);
      g.treasury = n(a.cash, g.treasury);
      return 'Done';
    }
    case 'phase': {
      const ph = Math.max(0, Math.min(2, Math.round(n(a.phase, 0))));
      m.phase = ph;
      m.phaseYears = 1;
      m.growth = ph === 2 ? -0.025 : ph === 1 ? 0.045 : 0.022;
      for (const x of sim.regions.all()) x.econ = undefined;
      return PHASE_NAMES[ph];
    }
    case 'crash': {
      const pct = Math.max(1, Math.min(99, n(a.pct, 35)));
      m.stock *= 1 - pct / 100;
      m.stockRet = -pct / 100;
      if (sim.tally) sim.tally.crashes++;
      return `Shares lost ${pct}%`;
    }
    case 'inflation':
      m.inflation = n(a.pct, m.inflation * 100) / 100;
      return 'Done';
    case 'limit': {
      const kind = String(a.kind ?? 'none');
      if (kind === 'keep') return sim.limit ? `People in ${sim.limit.label} stay in ${sim.limit.label}` : 'People move anywhere';
      if (kind === 'none') {
        sim.limit = null;
        return 'People move anywhere';
      }
      if (kind !== 'town' && kind !== 'state' && kind !== 'country') fail('Unknown area');
      const label = kind === 'town' ? sim.label(rr) : kind === 'state' ? sim.stateName(rr) : sim.countryName(rr);
      if (!label) fail('Unknown area');
      sim.limit = { kind: kind as 'town' | 'state' | 'country', country: sim.countryOf(rr), state: sim.stateName(rr), town: sim.townKey(rr), label };
      return `People in ${label} stay in ${label}`;
    }
  }
  return fail('Unknown action');
}
