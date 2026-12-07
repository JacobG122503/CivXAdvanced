/**
 * The news: every life event in the world as it happens (moves, jobs, couples, weddings, births,
 * deaths, crimes, illness, elections, businesses...), in sentences with clickable names. Kept as a
 * ring of the latest few thousand; following someone, the news is their life and that of the people
 * around them (partner, family, household, friends), read from the registry so none of it is missed.
 */
import { Clock, DAY } from './clock';
import { EDU, EDU_NAMES } from './economy';
import { whyText, WHY } from './migration';
import { ALIVE, EV } from './registry';
import { friendsOf } from './social';
import type { NewsItem } from '../shared/messages';
import type { Sim } from './sim';

const CAP = 5000;
/** Kinds beyond the registry's: a birth (arg = mother), a death (arg = age), a headline. */
export const NEWS = { BIRTH: 1001, DEATH: 1002, HEADLINE: 1003 } as const;

/** Registry events that aren't news of their own (folded into others, or told by the other party). */
const QUIET = new Set<number>([EV.WHY, EV.WHY_STUDY, EV.MET, EV.ABROAD, EV.KILLED]);
/** Events both people get: told once. */
const BOTH = new Set<number>([EV.PAIRED, EV.MARRIED, EV.DIVORCED, EV.BROKE_UP]);

export class News {
  private t = new Float64Array(CAP);
  private kind = new Int32Array(CAP);
  private id = new Int32Array(CAP);
  private arg = new Int32Array(CAP);
  private head: ((string | number)[] | null)[] = new Array(CAP).fill(null);
  /** Items ever added; item n is at n % CAP while n > seq - CAP. */
  seq = 0;

  constructor(private sim: Sim) {}

  add(kind: number, id: number, arg: number, parts: (string | number)[] | null = null) {
    // Skipping years: nothing is reported as it happens (the skip's summary tells the story).
    if (this.sim.isFast()) return;
    const i = this.seq % CAP;
    this.t[i] = this.sim.clock.t;
    this.kind[i] = kind;
    this.id[i] = id;
    this.arg[i] = arg;
    this.head[i] = parts;
    this.seq++;
  }

  /** A registry event, as it's recorded. */
  event(id: number, day: number, kind: number, arg: number) {
    if (QUIET.has(kind) || day < this.sim.clock.day - 1) return;
    if (BOTH.has(kind) && arg < id) return;
    this.add(kind, id, arg);
  }

  clear() {
    this.seq = 0;
    this.head.fill(null);
  }

  /** The latest items after `after` (newest last), at most `limit`. */
  since(after: number, limit: number): NewsItem[] {
    const from = Math.max(after, this.seq - CAP, this.seq - limit);
    const out: NewsItem[] = [];
    for (let n = from; n < this.seq; n++) {
      const i = n % CAP;
      const parts = this.head[i] ?? text(this.sim, this.kind[i], this.id[i], this.arg[i], Math.floor(this.t[i] / DAY));
      if (!parts) continue;
      out.push({ seq: n + 1, date: dateTime(this.sim, this.t[i]), parts: resolve(this.sim, parts) });
    }
    return out;
  }

  /** Someone's life and that of everyone around them, latest `limit` items (newest last). */
  about(who: number, limit: number): NewsItem[] {
    const sim = this.sim, reg = sim.reg;
    if (!reg.known(who)) return [];
    const rel = relations(sim, who);
    const items: { day: number; order: number; parts: (string | number)[]; rel: string }[] = [];
    const seen = new Set<string>();
    let order = 0;
    for (const [id, label] of rel) {
      const born = reg.birth[id];
      // Births of the people around them (their own too), and deaths.
      if (born >= sim.startDay) {
        const m = reg.mother[id], f = reg.father[id];
        if (rel.has(m) || rel.has(f) || id === who) items.push({ day: born, order: order++, parts: birthText(sim, id), rel: label });
      }
      for (const e of reg.events(id)) {
        if (e.kind === EV.WHY || e.kind === EV.WHY_STUDY || e.kind === EV.MET || e.kind === EV.ABROAD) continue;
        // Killing is told by the victim's side unless it's the person followed who did it.
        if (e.kind === EV.KILLED && id !== who) continue;
        if (BOTH.has(e.kind)) {
          const k = `${e.day}:${e.kind}:${Math.min(id, e.arg)}:${Math.max(id, e.arg)}`;
          if (seen.has(k)) continue;
          seen.add(k);
        }
        const parts = text(sim, e.kind, id, e.arg, e.day);
        if (parts) items.push({ day: e.day, order: order++, parts, rel: label });
      }
      if (reg.death[id] !== ALIVE) {
        const age = Math.floor((reg.death[id] - born) / 365.2425);
        items.push({ day: reg.death[id], order: order++, parts: deathText(sim, id, age), rel: label });
      }
    }
    items.sort((a, b) => a.day - b.day || a.order - b.order);
    return items.slice(-limit).map((x, k) => ({ seq: k + 1, date: Clock.dateOf(x.day, sim.clock.startYear), parts: resolve(sim, x.parts), rel: x.rel || undefined }));
  }
}

const resolve = (sim: Sim, parts: (string | number)[]) => parts.map((x) => (typeof x === 'number' ? sim.ref(x) : x));

/** The date, and the time of day when it isn't the midnight round of life events. */
function dateTime(sim: Sim, t: number) {
  const day = Math.floor(t / DAY);
  const min = Math.floor((t - day * DAY) / 60);
  const h = Math.floor(min / 60), m = min % 60;
  const date = Clock.dateOf(day, sim.clock.startYear);
  return min < 1 ? date : `${date}, ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The people around someone, with how they're related ('' for the person themselves). */
function relations(sim: Sim, who: number): Map<number, string> {
  const reg = sim.reg;
  const out = new Map<number, string>([[who, '']]);
  const put = (id: number, label: string) => {
    if (id && reg.known(id) && !out.has(id)) out.set(id, label);
  };
  const sexed = (id: number, f: string, m: string) => (reg.sex(id) === 'F' ? f : m);
  const partner = reg.partner[who];
  if (partner) put(partner, sim.marriedTo(who, partner) ? sexed(partner, 'Wife', 'Husband') : 'Partner');
  for (const p of reg.parents(who)) {
    put(p, sexed(p, 'Mother', 'Father'));
    for (const g of reg.parents(p)) put(g, sexed(g, 'Grandmother', 'Grandfather'));
    for (const s of reg.kids(p)) if (s !== who) put(s, sexed(s, 'Sister', 'Brother'));
  }
  for (const k of reg.kids(who)) {
    put(k, sexed(k, 'Daughter', 'Son'));
    for (const g of reg.kids(k)) put(g, sexed(g, 'Granddaughter', 'Grandson'));
  }
  // Everyone they've been with.
  for (const e of reg.events(who)) if (e.kind === EV.PAIRED) put(e.arg, 'Ex-partner');
  const p = sim.persons.get(who);
  if (p) {
    const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
    if (hh) for (const m of hh.members) put(m, 'Household');
    for (const f of friendsOf(sim, p)) put(f.q.id, 'Friend');
  }
  return out;
}

function birthText(sim: Sim, id: number): (string | number)[] {
  const reg = sim.reg;
  const m = reg.mother[id], f = reg.father[id];
  const where = reg.bornIn[id] >= 0 ? ` in ${sim.where(reg.bornIn[id])}` : '';
  if (m && f) return [id, ' was born to ', m, ' and ', f, where];
  if (m || f) return [id, ' was born to ', m || f, where];
  return [id, ` was born${where}`];
}

function deathText(sim: Sim, id: number, age: number): (string | number)[] {
  const where = sim.reg.diedIn[id] >= 0 ? ` in ${sim.where(sim.reg.diedIn[id])}` : '';
  return [id, ` died aged ${age}${where}`];
}

const lc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const money = (n: number) => `$${n.toLocaleString('en-US')}`;

/** One event as a sentence about `id` (null: not news). */
function text(sim: Sim, kind: number, id: number, arg: number, day: number): (string | number)[] | null {
  const reg = sim.reg;
  const s = (k: number) => reg.strings[k] ?? '';
  const where = (r: number) => (r >= 0 ? sim.where(r) : 'somewhere');
  const person = (x: number) => (x && reg.known(x) ? [x] : ['someone']);
  switch (kind) {
    case NEWS.BIRTH:
      return birthText(sim, id);
    case NEWS.DEATH:
      return deathText(sim, id, arg);
    case EV.MOVED: {
      // Why: the reason recorded when they set out.
      let why = 0;
      for (const e of reg.events(id)) if (e.day <= day && e.kind === EV.WHY) why = e.arg;
      const code = why & 7, about = why >>> 3;
      const tail: (string | number)[] = [];
      if (code === WHY.WITH || code === WHY.FAMILY) {
        if (about && reg.known(about)) tail.push(` ${whyText(code)} `, about);
      } else if (code) tail.push(` ${whyText(code)}`);
      return [id, ` moved to ${where(arg)}`, ...tail];
    }
    case EV.LEFT_HOME:
      return [id, ' moved out of the family home'];
    case EV.PAIRED:
      return [id, ' got together with ', ...person(arg)];
    case EV.MARRIED:
      return [id, ' married ', ...person(arg)];
    case EV.DIVORCED:
      return [id, ' and ', ...person(arg), ' divorced'];
    case EV.BROKE_UP:
      return [id, ' split up with ', ...person(arg)];
    case EV.NAME:
      return [id, ` took a new name (was ${reg.firstName(id)} ${s(arg)})`];
    case EV.JOB:
      return [id, ` ${lc(sim.jobText(s(arg)))}`];
    case EV.GRADUATED: {
      const lvl = arg & 7, at = arg >>> 3;
      return lvl <= EDU.HIGH ? [id, ' finished high school'] : [id, ` earned a ${EDU_NAMES[lvl].toLowerCase()}${at ? ` at ${s(at)}` : ''}`];
    }
    case EV.COLLEGE: {
      const lvl = arg & 7, at = arg >>> 3;
      return [id, ` started a ${EDU_NAMES[lvl].toLowerCase()}${at ? ` at ${s(at)}` : ''}`];
    }
    case EV.DROPPED_OUT:
      return [id, ` left ${arg >>> 3 ? s(arg >>> 3) : 'college'} without finishing`];
    case EV.PROMOTED:
      return [id, ` was promoted to ${s(arg).toLowerCase()}`];
    case EV.LAID_OFF:
      return [id, arg ? ` lost their job (${s(arg)})` : ' lost their job'];
    case EV.QUIT:
      return [id, ' quit their job'];
    case EV.EVICTED:
      return [id, ` was evicted in ${where(arg)}`];
    case EV.BOUGHT_HOME:
      return [id, ` bought a home for ${money(arg * 1000)}`];
    case EV.PAID_OFF:
      return [id, ' paid off their mortgage'];
    case EV.INHERITED:
      return [id, ' inherited from ', ...person(arg)];
    case EV.FOUNDED:
      return [id, ` opened ${s(arg)}`];
    case EV.BANKRUPT:
      return [id, `'s business ${s(arg)} went bust`];
    case EV.TOOK_OVER:
      return [id, ` took over the family business, ${s(arg)}`];
    case EV.BOUGHT_BIZ:
      return [id, ` bought ${s(arg)}`];
    case EV.ELECTED:
      return [id, ` was elected mayor of ${s(arg)}`];
    case EV.LOST_VOTE:
      return [id, ` ran for mayor of ${s(arg)} and lost`];
    case EV.ILL:
      return [id, ` fell ill: ${s(arg)}`];
    case EV.DISABLED:
      return [id, ' was left with a disability'];
    case EV.CRIME:
      return [id, ` committed ${s(arg)}`];
    case EV.CONVICTED:
      return [id, ` was convicted of ${s(arg)}`];
    case EV.PRISON:
      return [id, ` was sent to prison: ${s(arg)}`];
    case EV.RELEASED:
      return [id, ' was released from prison'];
    case EV.VICTIM:
      return [id, ` was the victim of ${s(arg)}`];
    case EV.FEUD:
      return [id, ' fought the other heirs over the estate of ', ...person(arg)];
    case EV.KILLED:
      return [id, ' killed ', ...person(arg)];
    case EV.MURDERED:
      return [id, ' was killed by ', ...person(arg)];
  }
  return null;
}
