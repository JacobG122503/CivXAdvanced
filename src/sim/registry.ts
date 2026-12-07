/**
 * Everyone who ever lived, by id: name, sex, birth and death, parents, latest partner, where they
 * were born and died, generation, descendant count, and a short log of life events.
 * Stored as growable typed columns so millions of people (and their whole ancestry) stay cheap
 * to keep, query and save. Living people also have a Person object for the simulation.
 */

export const ALIVE = 0x7fffffff;
/** Birth day of an id that was never used (ids from very old saves can have holes). */
export const UNKNOWN = -0x7fffffff;

export const FLAG = { FEMALE: 1, SPAWNED: 2, CUSTOM: 4, FAVORITE: 8, MARRIED: 16, DIVORCED: 32 } as const;

/** Life events: [day, kind, arg]. */
export const EV = {
  /** Moved to another town; arg = region id. */
  MOVED: 1,
  /** Partnered; arg = partner id. */
  PAIRED: 2,
  /** Started a job; arg = string id of the workplace label. */
  JOB: 3,
  /** Moved out of the parents' home; arg = region id. */
  LEFT_HOME: 4,
  /** Arrived in a new country; arg = region id. */
  ABROAD: 5,
  /** Why the last move happened; arg = reason (low 3 bits) | person it was about << 3. */
  WHY: 6,
  /** Married; arg = spouse id. */
  MARRIED: 7,
  /** Divorced; arg = former spouse id. */
  DIVORCED: 8,
  /** Split up (never married); arg = former partner id. */
  BROKE_UP: 9,
  /** Changed family name; arg = string id of the name they had before. */
  NAME: 10,
  /** Finished a school; arg = EDU level | string id of the school << 3. */
  GRADUATED: 11,
  /** Started a degree; arg = EDU level | string id of the school << 3. */
  COLLEGE: 12,
  /** Left a degree unfinished; arg as COLLEGE. */
  DROPPED_OUT: 13,
  /** Promoted; arg = string id of the new job title. */
  PROMOTED: 14,
  /** Lost their job. */
  LAID_OFF: 15,
  /** Evicted (couldn't pay the rent); arg = region id. */
  EVICTED: 16,
  /** Bought a home; arg = price in thousands of US$. */
  BOUGHT_HOME: 17,
  /** Paid off the mortgage. */
  PAID_OFF: 18,
  /** Inherited from someone; arg = their id. */
  INHERITED: 19,
  /** The next move was to go to college. */
  WHY_STUDY: 20,
  /** Started a business; arg = string id of its name. */
  FOUNDED: 21,
  /** Their business went bust; arg = string id of its name. */
  BANKRUPT: 22,
  /** Took over the family business; arg = string id of its name. */
  TOOK_OVER: 23,
  /** Bought a business; arg = string id of its name. */
  BOUGHT_BIZ: 24,
  /** Elected mayor; arg = string id of the town. */
  ELECTED: 25,
  /** Ran for mayor and lost; arg = string id of the town. */
  LOST_VOTE: 26,
  /** Fell ill (in hospital); arg = string id of what and how long. */
  ILL: 27,
  /** Left with a disability. */
  DISABLED: 28,
  /** Committed a crime; arg = string id of what. */
  CRIME: 29,
  /** Convicted (without prison); arg = string id of what. */
  CONVICTED: 30,
  /** Sent to prison; arg = string id of the sentence. */
  PRISON: 31,
  /** Released from prison. */
  RELEASED: 32,
  /** Robbed or attacked; arg = string id of what. */
  VICTIM: 33,
  /** How they met their new partner (social.MET). */
  MET: 34,
  /** Fought with the other heirs over an estate; arg = whose. */
  FEUD: 35,
  /** Killed someone (murder or manslaughter); arg = their id. */
  KILLED: 36,
  /** Was killed by someone; arg = their id. */
  MURDERED: 37,
  /** Quit their job. */
  QUIT: 38,
} as const;

type Int32Col = 'birth' | 'death' | 'mother' | 'father' | 'partner' | 'first' | 'last' | 'bornIn' | 'diedIn' | 'kidHead' | 'nextM' | 'nextF' | 'evHead';
const INT_COLS: Int32Col[] = ['birth', 'death', 'mother', 'father', 'partner', 'first', 'last', 'bornIn', 'diedIn', 'kidHead', 'nextM', 'nextF', 'evHead'];

export interface NewPerson {
  sex: 'M' | 'F';
  birthDay: number;
  first: string;
  last: string;
  mother?: number;
  father?: number;
  flags?: number;
  bornIn: number;
  /** Only when restoring old saves: a specific id. */
  id?: number;
}

export class Registry {
  /** Next unused id (ids start at 1; 0 means nobody). */
  size = 1;
  private cap = 0;
  birth = new Int32Array(0);
  death = new Int32Array(0);
  mother = new Int32Array(0);
  father = new Int32Array(0);
  /** Latest partner, alive or dead (0 = never partnered). */
  partner = new Int32Array(0);
  first = new Int32Array(0);
  last = new Int32Array(0);
  bornIn = new Int32Array(0);
  diedIn = new Int32Array(0);
  /** Youngest child; older siblings are reached through nextM / nextF. */
  kidHead = new Int32Array(0);
  /** Next older child of the same mother / father. */
  nextM = new Int32Array(0);
  nextF = new Int32Array(0);
  evHead = new Int32Array(0);
  flags = new Uint8Array(0);
  gen = new Uint16Array(0);
  nKids = new Uint16Array(0);
  moves = new Uint16Array(0);
  /**
   * Descendants ever born within four generations (children to great-great-grandchildren). Kept as
   * people are born; the full count, which can run into millions, is worked out when asked for.
   */
  desc = new Uint32Array(0);
  /** Scratch marks for ancestor walks (not saved). */
  private mark = new Uint32Array(0);
  private stamp = 0;

  /** Interned strings: names and workplace labels. */
  strings: string[] = [''];
  private sidx = new Map<string, number>([['', 0]]);
  /** Event log, 4 ints per event: day, kind, arg, previous event of the same person. */
  ev = new Int32Array(4 * 1024);
  evN = 1;
  /** People ever recorded, and how many of them were spawned. */
  count = 0;
  spawned = 0;

  constructor(cap = 1024) {
    this.grow(cap);
  }

  private grow(min: number) {
    if (min <= this.cap) return;
    const cap = Math.max(min, Math.ceil(this.cap * 1.6), 1024);
    const resize = <T extends Int32Array | Uint8Array | Uint16Array | Uint32Array>(a: T, fill = 0): T => {
      const b = new (a.constructor as { new (n: number): T })(cap);
      b.set(a);
      if (fill) b.fill(fill, a.length);
      return b;
    };
    const FILL: Partial<Record<Int32Col, number>> = { birth: UNKNOWN, death: ALIVE, bornIn: -1, diedIn: -1 };
    for (const k of INT_COLS) this[k] = resize(this[k], FILL[k] ?? 0);
    this.flags = resize(this.flags);
    this.gen = resize(this.gen);
    this.nKids = resize(this.nKids);
    this.moves = resize(this.moves);
    this.desc = resize(this.desc);
    this.mark = resize(this.mark);
    this.cap = cap;
  }

  str(s: string): number {
    let i = this.sidx.get(s);
    if (i == null) {
      i = this.strings.length;
      this.strings.push(s);
      this.sidx.set(s, i);
    }
    return i;
  }

  known(id: number) {
    return id > 0 && id < this.size && this.birth[id] !== UNKNOWN;
  }
  isAlive(id: number) {
    return this.known(id) && this.death[id] === ALIVE;
  }
  name(id: number) {
    return this.known(id) ? `${this.strings[this.first[id]]} ${this.strings[this.last[id]]}` : 'Someone';
  }
  firstName(id: number) {
    return this.strings[this.first[id]];
  }
  lastName(id: number) {
    return this.strings[this.last[id]];
  }
  sex(id: number): 'M' | 'F' {
    return this.flags[id] & FLAG.FEMALE ? 'F' : 'M';
  }
  has(id: number, f: number) {
    return (this.flags[id] & f) !== 0;
  }
  set(id: number, f: number, on: boolean) {
    if (on) this.flags[id] |= f;
    else this.flags[id] &= ~f;
  }

  add(o: NewPerson): number {
    const id = o.id ?? this.size;
    this.grow(id + 1);
    this.size = Math.max(this.size, id + 1);
    this.count++;
    this.birth[id] = o.birthDay;
    this.death[id] = ALIVE;
    this.first[id] = this.str(o.first);
    this.last[id] = this.str(o.last);
    this.bornIn[id] = o.bornIn;
    this.flags[id] = (o.sex === 'F' ? FLAG.FEMALE : 0) | (o.flags ?? 0);
    if (o.flags && o.flags & FLAG.SPAWNED) this.spawned++;
    const m = o.mother ?? 0, f = o.father ?? 0;
    this.mother[id] = m;
    this.father[id] = f;
    let g = 0;
    if (m && this.known(m)) {
      this.nextM[id] = this.kidHead[m];
      this.kidHead[m] = id;
      this.nKids[m]++;
      g = Math.max(g, this.gen[m]);
    }
    if (f && this.known(f)) {
      this.nextF[id] = this.kidHead[f];
      this.kidHead[f] = id;
      this.nKids[f]++;
      g = Math.max(g, this.gen[f]);
    }
    this.gen[id] = g + 1;
    // Counting every ancestor of every baby would grow without end (cousins marry, lines merge):
    // only the four generations above are kept up to date.
    if (m || f) this.nearAncestors(id, 4, (a) => this.desc[a]++);
    return id;
  }

  rename(id: number, first: string, last: string) {
    this.first[id] = this.str(first);
    this.last[id] = this.str(last);
  }

  died(id: number, day: number, regionId: number) {
    this.death[id] = day;
    this.diedIn[id] = regionId;
  }

  setPartners(a: number, b: number) {
    this.partner[a] = b;
    this.partner[b] = a;
  }

  /** Children, youngest first. */
  kids(id: number): number[] {
    const out: number[] = [];
    let c = this.kidHead[id];
    while (c) {
      out.push(c);
      c = this.mother[c] === id ? this.nextM[c] : this.nextF[c];
    }
    return out;
  }

  parents(id: number): number[] {
    const out: number[] = [];
    if (this.mother[id]) out.push(this.mother[id]);
    if (this.father[id]) out.push(this.father[id]);
    return out;
  }

  isParentOf(parent: number, child: number) {
    return parent !== 0 && (this.mother[child] === parent || this.father[child] === parent);
  }

  /** Siblings or parent and child. */
  related(a: number, b: number) {
    if (this.isParentOf(a, b) || this.isParentOf(b, a)) return true;
    const ma = this.mother[a], fa = this.father[a];
    return (ma !== 0 && ma === this.mother[b]) || (fa !== 0 && fa === this.father[b]);
  }

  /** Every distinct ancestor of a person, each visited once. */
  forAncestors(id: number, fn: (a: number) => void) {
    const s = ++this.stamp;
    const stack = [this.mother[id], this.father[id]];
    while (stack.length) {
      const a = stack.pop()!;
      if (!a || this.mark[a] === s) continue;
      this.mark[a] = s;
      fn(a);
      stack.push(this.mother[a], this.father[a]);
    }
  }

  /** Ancestors up to `depth` generations back, each once. */
  nearAncestors(id: number, depth: number, fn: (a: number) => void) {
    const s = ++this.stamp;
    let frontier = [this.mother[id], this.father[id]];
    for (let d = 0; d < depth && frontier.length; d++) {
      const next: number[] = [];
      for (const a of frontier) {
        if (!a || this.mark[a] === s) continue;
        this.mark[a] = s;
        fn(a);
        if (d + 1 < depth) next.push(this.mother[a], this.father[a]);
      }
      frontier = next;
    }
  }

  /** Every descendant (breadth first), each once. */
  descendants(id: number): number[] {
    const s = ++this.stamp;
    const out: number[] = [];
    let frontier = [id];
    while (frontier.length) {
      const next: number[] = [];
      for (const x of frontier)
        for (const c of this.kids(x)) {
          if (this.mark[c] === s) continue;
          this.mark[c] = s;
          out.push(c);
          next.push(c);
        }
      frontier = next;
    }
    return out;
  }

  event(id: number, day: number, kind: number, arg: number) {
    if (this.evN * 4 + 4 > this.ev.length) {
      const b = new Int32Array(Math.ceil(this.ev.length * 1.6));
      b.set(this.ev);
      this.ev = b;
    }
    const i = this.evN++;
    const o = i * 4;
    this.ev[o] = day;
    this.ev[o + 1] = kind;
    this.ev[o + 2] = arg;
    this.ev[o + 3] = this.evHead[id];
    this.evHead[id] = i;
    if (kind === EV.MOVED) this.moves[id]++;
    this.onEvent?.(id, day, kind, arg);
  }

  /** Told of every event as it's recorded (the news). */
  onEvent: ((id: number, day: number, kind: number, arg: number) => void) | null = null;

  /** Day of a person's latest event of a kind, or NaN. */
  lastEvent(id: number, kind: number): number {
    for (let i = this.evHead[id]; i; i = this.ev[i * 4 + 3]) if (this.ev[i * 4 + 1] === kind) return this.ev[i * 4];
    return NaN;
  }

  /** Whether a and b had split up (divorce or break-up) on or before `day`. */
  splitBy(a: number, b: number, day: number): boolean {
    for (let i = this.evHead[a]; i; i = this.ev[i * 4 + 3]) {
      const k = this.ev[i * 4 + 1];
      if ((k === EV.DIVORCED || k === EV.BROKE_UP) && this.ev[i * 4 + 2] === b && this.ev[i * 4] <= day) return true;
    }
    return false;
  }

  /** The family name someone was born with (before any marriage). */
  birthName(id: number): string {
    let first = -1;
    for (let i = this.evHead[id]; i; i = this.ev[i * 4 + 3]) if (this.ev[i * 4 + 1] === EV.NAME) first = this.ev[i * 4 + 2];
    return this.strings[first >= 0 ? first : this.last[id]];
  }

  /** The id of an interned string, or -1 (without adding it). */
  strId(s: string): number {
    return this.sidx.get(s) ?? -1;
  }

  /** A person's events, oldest first. */
  events(id: number): { day: number; kind: number; arg: number }[] {
    const out: { day: number; kind: number; arg: number }[] = [];
    for (let i = this.evHead[id]; i; i = this.ev[i * 4 + 3]) out.push({ day: this.ev[i * 4], kind: this.ev[i * 4 + 1], arg: this.ev[i * 4 + 2] });
    return out.reverse();
  }

  save() {
    const n = this.size;
    const cols: Record<string, ArrayBufferView> = {};
    for (const k of INT_COLS) cols[k] = this[k].slice(0, n);
    cols.flags = this.flags.slice(0, n);
    cols.gen = this.gen.slice(0, n);
    cols.nKids = this.nKids.slice(0, n);
    cols.moves = this.moves.slice(0, n);
    cols.desc = this.desc.slice(0, n);
    return { size: n, count: this.count, spawned: this.spawned, cols, strings: this.strings, ev: this.ev.slice(0, this.evN * 4), evN: this.evN };
  }

  static load(s: ReturnType<Registry['save']>): Registry {
    const r = new Registry(Math.max(1024, s.size + 1024));
    r.size = s.size;
    r.count = s.count;
    r.spawned = s.spawned ?? 0;
    const c = s.cols as unknown as Record<string, ArrayLike<number>>;
    for (const k of INT_COLS) if (c[k]) r[k].set(c[k]);
    for (const k of ['flags', 'gen', 'nKids', 'moves', 'desc'] as const) if (c[k]) r[k].set(c[k]);
    r.strings = s.strings.slice();
    r.sidx = new Map(r.strings.map((x, i) => [x, i]));
    r.ev = new Int32Array(Math.max(4 * 1024, s.ev.length + 4 * 1024));
    r.ev.set(s.ev);
    r.evN = s.evN;
    return r;
  }
}
